# Integration Hub · demonstração

> **Código para avaliação.** Pode ser lido e executado localmente, só para avaliar o trabalho do autor. Não é permitido usar em outros projetos, distribuir ou vender. Veja [LICENSE](LICENSE).
>
> _Source available for evaluation only: you may read it and run it locally. See [LICENSE](LICENSE)._

**Demonstração no ar:** https://lucaseduardo.com/demos/integration-hub/ · **Portfólio:** https://lucaseduardo.com

Um hub fictício que sincroniza **clientes e pedidos** entre quatro sistemas, cada um com um protocolo diferente:
loja (REST/JSON), CRM (SOQL com upsert por external id), ERP (OData V2 com token CSRF) e transportadora (SOAP).
Dá para quebrar o ERP, ver as tentativas se esgotarem, reparar e retomar a partir da etapa que falhou.

> Demonstração com dados fictícios. **Sem vínculo com SAP ou Salesforce.** Os formatos seguem a documentação pública,
> mas são simulações: não é uma implementação completa de nenhum dos produtos.

## Como rodar

Pré-requisitos: Node 22.13+ (usa `node:sqlite`), pnpm 10, Docker com Compose v2.

```bash
# Interface estática (mock, sem rede), em dist-web/
./build-web.sh
# Testes: contrato (mock e HTTP), motor, hub, traduções
pnpm install --frozen-lockfile && pnpm test
pnpm typecheck
# Ponta a ponta no build estático (Playwright + axe)
pnpm test:e2e

# Stack completa (API + 4 simuladores + interface), tudo em 127.0.0.1
docker compose up -d --build
# Abrir http://127.0.0.1:4711/demos/integration-hub/
docker compose down          # para tudo
docker compose down -v       # para tudo e apaga os dados (reset)
```

Sem Docker, em dois terminais de desenvolvimento: `pnpm start:server` (com `ROLE=all`, padrão) e
`pnpm exec vite --config web/vite.config.ts` com `VITE_ADAPTER=http`.

`pnpm reset:data` apaga `.data/` (banco local). O backend semeia **só banco vazio**; reiniciar não repõe dados.
Não há `restart: unless-stopped`: a demo não sobe sozinha com a máquina.

## Arquitetura

```
shared/      código puro (TypeScript sem Node): fluxos, política de retry, motor, mensagens de protocolo,
             regras dos simuladores, estatísticas, semente. Usado pelo servidor e pelo mock.
server/      API (Fastify) + conectores reais + 4 simuladores + SQLite (node:sqlite)
web/         Vue 3 + TypeScript + Vite; roteamento por hash; adaptador mock (em memória) ou HTTP
test/        suíte de contrato compartilhada (valida respostas com os schemas de contracts/integration-hub.yaml)
docker-compose.yml, Dockerfile (API e simuladores), Dockerfile.web (interface)
```

- **Um motor, dois adaptadores.** `shared/engine.ts` decide a ordem das etapas, o orçamento de tentativas, o backoff e a
  retomada. O servidor injeta portas que fazem HTTP real e gravam no SQLite. O mock injeta portas em memória com os
  mesmos efeitos de falha (`shared/remote.ts`). Os textos das requisições são gerados por `shared/requests.ts`, para
  que o que a interface mostra seja o que é enviado.
- **Quatro serviços simulados**, cada um com seu próprio processo (`ROLE=storefront|crm|erp|carrier`) e porta
  (4712–4715). A API (4710) fala com eles por HTTP. O papel `all` sobe tudo num processo, para desenvolvimento.
- **Estado persistido.** Cada transição de estado é gravada no SQLite antes de seguir. Não existe fila separada: a
  sincronização é a própria linha, e o laço do motor retoma tudo que está em `queued`, `running` ou `retrying`. Não há
  janela entre "gravar estado" e "enfileirar tarefa", porque não há segunda escrita.

## Motor e idempotência

- **Ordem canônica** do fixture `flows`: cliente → loja, CRM, ERP; pedido → loja, CRM (`upsert-crm-order`), ERP
  (`create-erp-order`), transportadora.
- **Até 4 tentativas por execução.** Backoff exponencial com jitter "igual" (metade fixa, metade aleatória), teto de 8 s.
  `Retry-After` em 429 é respeitado. Timeout do cliente: 1,2 s.
- **Erro definitivo** (`rejected`, ex.: 4xx de validação) falha a etapa na hora, sem nova tentativa.
- **Retry manual** (`POST /syncs/{id}/retry`) só para `failed`: a etapa que falhou volta com **novo orçamento de 4**;
  `attempts` continua numerando e mantém o histórico de todas as execuções.
- **Etapas concluídas nunca são repetidas**, inclusive depois de restart (teste de restart em `server/test/hub.test.ts`).
- **Idempotência em `POST /syncs`**: a mesma `Idempotency-Key` com o mesmo corpo devolve a sincronização original (200); com
  corpo diferente, 409. A verificação e a inserção acontecem numa única transação `BEGIN IMMEDIATE`. Dez envios
  simultâneos com a mesma chave geram uma sincronização (teste de concorrência).
- **Idempotência downstream.** Cada etapa **busca antes de criar**: CRM (consulta SOQL e depois upsert com `PATCH`
  por external id: 201 cria, 204 atualiza), ERP (busca do parceiro pelo id da loja e do pedido pelo número do pedido do cliente) e
  transportadora (o simulador devolve a remessa existente para a mesma referência). Assim, uma escrita gravada antes
  de um timeout não vira duplicata: a tentativa seguinte encontra o registro. O teste `server/test/engine.test.ts`
  cobre exatamente esse caso, e `server/test/review.test.ts` (item 8) reproduz o timeout depois do commit por HTTP,
  com um proxy que grava o primeiro POST e só então responde.
- **CRM e ERP atualizam, não só criam.** No CRM, cada `upsert-crm` faz consulta e depois `PATCH` pelo external id, sempre,
  então dados alterados (ex.: nome) chegam ao sistema. No ERP, se o parceiro já existe, ele é atualizado com `PATCH`
  (`If-Match: *`); senão é criado. Pedidos de venda no ERP só são criados uma vez por pedido (`GET` antes do `POST`).
- **Uma execução por registro.** Duas sincronizações do mesmo registro, com chaves diferentes, nunca rodam ao mesmo
  tempo: o hub guarda um conjunto de registros ocupados e o mock faz o mesmo. Isso vale também depois de reinício, com a
  fila retomada em ordem (`review.test.ts`, itens 5 e C).
- **Falha do motor fora da chamada** (ex.: gravação falha, disco cheio) não reinicia em laço: há backoff e, após 5
  falhas seguidas, a sincronização fica parada até o próximo reinício (`review.test.ts`, item B).
- **Parada graciosa.** `SIGTERM`/`SIGINT` param de aceitar trabalho, esperam (até 5 s) as execuções em andamento e só
  então fecham o banco.

## Falhas simuladas

Cada sistema aceita um modo de falha, alterado pela interface ou pela API (`PUT /api/systems/{id}/fault`):

| Modo | Efeito no simulador |
|---|---|
| `server_error` | HTTP 503 com o formato de erro do protocolo; nada é gravado |
| `rate_limit` | HTTP 429 com `Retry-After: 2` |
| `timeout` | Leitura: a resposta atrasa além do timeout do cliente. **Escrita: grava e só depois responde** (é o caso de duplicata) |

## Decisões

- **Rótulos.** Listas, detalhe e visão geral mostram o rótulo do registro (ex.: `PED-2036 · Escola Novo Traço`), não o id
  interno. O badge do modo mostra "Simulado" no mock e "HTTP" no modo servidor.
- **Mock como padrão público.** `./build-web.sh` gera o build com adaptador mock: sem rede, sem CDN, estado por aba
  (`sessionStorage`), tempos reduzidos (≈ 0,2–0,5 s por chamada). O modo HTTP usa `VITE_ADAPTER=http`.
- **Mesmos contratos nos dois lados.** A suíte `test/contract/suite.ts` roda contra o mock, contra o backend em portas
  efêmeras (`server/test/contract-http.test.ts`) e contra a stack do compose (`HUB_LIVE_URL=http://127.0.0.1:4710`).
- **Saúde do sistema** deriva do modo de falha: normal → saudável; `timeout` e `rate_limit` → degradado; `server_error` → fora do ar.
- **Erros na interface** são traduzidos por código e por resultado (`outcome_*`), nunca pela mensagem crua da API.
- **Números e datas** seguem o idioma escolhido (`Intl`). Nomes de paleta vêm de `packages/tokens/palettes.json`.
- **Parâmetros de URL inválidos** (`?lang=`, `?palette=`) caem no padrão; uma sincronização inexistente mostra erro sem quebrar a página.
- **Listas paginadas.** Sincronizações mostram 10 por página com o total ("Página x de y"); nada é cortado sem aviso.
- **Interface.** Fonte Manrope e JetBrains Mono, servidas localmente pelo `@fontsource-variable` (licença SIL OFL 1.1).
  Cores só pelas variáveis de `packages/tokens/palettes.css`. Abaixo de 720 px, a navegação vira barra inferior e o fluxo
  vira coluna. O cabeçalho cabe numa linha em 360 px.

## Desvios do contrato e do protocolo real

- **`BusinessPartnerIDByExtSystem` no corpo de `A_BusinessPartner`.** O nome do campo que guarda o número do parceiro no
  sistema externo veio de uma resposta da comunidade SAP
  (https://answers.sap.com/questions/13242629/external-bp-number-in-standard-api-replicate-busin.html), não da
  documentação oficial. **Não foi confirmado** contra o `$metadata` de um sistema real nesta versão: antes de usar, confira
  no `$metadata` do sistema-alvo. O simulador usa esse campo para guardar o id da loja e busca por ele.
- **Redação.** Um sistema real redigiria dados pessoais, credenciais e cabeçalhos de autenticação nas mensagens
  guardadas. Aqui as mensagens são guardadas inteiras (cortadas em 1500 caracteres) porque todos os dados são fictícios.
  Nada disso deve ser copiado para produção sem redação.
- **Busca por nome e por número de pedido** para ERP e CRM. Em produção, a chave seria uma referência externa dedicada.
- **Erros do simulador** não seguem à risca os textos reais; só o formato (OData V2 `error.message.value`, Fault SOAP, lista de
  erros do Salesforce) é imitado.
- **Token CSRF** é um UUID em memória, sem cookie de sessão.
- **`GET /api/healthz`** é uma rota extra para o healthcheck do compose.

## Testes de ponta a ponta

- `pnpm test:e2e` roda o Playwright no build estático (`dist-web`), com o servidor `web/e2e/serve-dist.mjs`. Arquivo
  inexistente vira 404 (sem fallback para `index.html`), e qualquer 404 ou erro de console derruba o teste. A única
  exceção declarada é o 404 de um id de sincronização inexistente, testado de propósito.
- Modo HTTP: construa com `VITE_ADAPTER=http VITE_API_BASE=http://127.0.0.1:4710 VITE_OUT_DIR=../dist-http npx vite build --config web/vite.config.ts`
  (pasta `dist-http/`, ignorada pelo git), suba a stack com `docker compose up -d --build api storefront crm erp carrier`,
  sirva com `DIST_DIR=$PWD/dist-http PORT=4711 node web/e2e/serve-dist.mjs` e rode `pnpm test:e2e`. A suíte de contrato
  ao vivo é `HUB_LIVE_URL=http://127.0.0.1:4710 npx vitest run server/test/contract-live.test.ts`.
- Capturas em `docs/screenshots/`. Foram tiradas do modo HTTP (com a API real), para mostrar os estados de tentativa.

## O que é simulado (e o que não é)

- Simulados: os quatro sistemas, os formatos de mensagem, as falhas e os tempos.
- Não implementados: autenticação, OAuth, cookies de sessão do S/4HANA, Bulk API do Salesforce, WS-Security e WSDL,
  paginação real do OData, limites reais de cota e qualquer comportamento de produção.
- Não há dados pessoais: nomes, cidades e números são fictícios e gerados a partir de `contracts/fixtures/`.

## Limitações conhecidas

- Uma instância da API por banco SQLite. Não há coordenação entre processos.
- O mock guarda o estado por aba e não sincroniza entre abas.
- `timeout` com escrita grava de fato no simulador; o contrato de duplicata é testado no motor com porta falsa, não
  por HTTP, porque o `GET` de busca também sofre o timeout e impede a escrita no mesmo ciclo.
- As capturas são de desktop (1280 px) e 360 px, nas paletas escura e clara. As demais paletas são cobertas por axe.
- Não há contagem regressiva até a próxima tentativa: o contrato não expõe o horário da próxima tentativa.
