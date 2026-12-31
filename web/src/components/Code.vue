<script setup lang="ts">
// Mostra mensagem real com coloração leve. Sem v-html: cada trecho vira um nó de texto.
import { computed } from 'vue';
import type { Protocol } from '../../../shared/index';

const props = defineProps<{ text: string; protocol: Protocol }>();

type Rule = { cls: string; re: RegExp };
const RULES: Record<Protocol, Rule[]> = {
  REST: [
    { cls: 'tk-key', re: /"(?:\\.|[^"\\])*"(?=\s*:)/y },
    { cls: 'tk-str', re: /"(?:\\.|[^"\\])*"/y },
    { cls: 'tk-num', re: /-?\d+(?:\.\d+)?/y },
    { cls: 'tk-kw', re: /\b(?:true|false|null)\b/y },
    { cls: 'tk-kw', re: /\b(?:GET|POST|PUT|PATCH|DELETE)\b/y },
  ],
  SOQL: [
    { cls: 'tk-str', re: /'(?:\\.|[^'\\])*'/y },
    { cls: 'tk-kw', re: /\b(?:SELECT|FROM|WHERE|LIMIT|AND|OR|NULL)\b/y },
    { cls: 'tk-num', re: /\b\d+\b/y },
  ],
  ODATA: [
    { cls: 'tk-kw', re: /\b(?:GET|POST|PATCH|PUT|DELETE)\b/y },
    { cls: 'tk-attr', re: /\$\w+/y },
    { cls: 'tk-str', re: /'(?:''|[^'])*'/y },
    { cls: 'tk-kw', re: /\b(?:eq|ne|and|or)\b/y },
    { cls: 'tk-key', re: /\b(?:A_[A-Za-z]+|[A-Z][A-Za-z]+)\b(?=\s*\()/y },
  ],
  SOAP: [
    { cls: 'tk-com', re: /<!--[\s\S]*?-->/y },
    { cls: 'tk-tag', re: /<\/?[A-Za-z_][\w:.-]*/y },
    { cls: 'tk-tag', re: /\/?>/y },
    { cls: 'tk-attr', re: /[A-Za-z_:][\w:.-]*(?=\s*=)/y },
    { cls: 'tk-str', re: /"[^"]*"/y },
  ],
};

const tokens = computed(() => {
  const rules = RULES[props.protocol];
  const out: { text: string; cls: string }[] = [];
  const src = props.text;
  let i = 0;
  let plain = '';
  while (i < src.length) {
    let hit: { text: string; cls: string } | null = null;
    for (const r of rules) {
      r.re.lastIndex = i;
      const m = r.re.exec(src);
      if (m && m[0].length) { hit = { text: m[0], cls: r.cls }; break; }
    }
    if (hit) {
      if (plain) { out.push({ text: plain, cls: '' }); plain = ''; }
      out.push(hit);
      i += hit.text.length;
    } else {
      plain += src[i];
      i += 1;
    }
  }
  if (plain) out.push({ text: plain, cls: '' });
  return out;
});
</script>
<template>
  <code class="code-block" :data-protocol="protocol"><template v-for="(t, i) in tokens" :key="i"><span v-if="t.cls" :class="t.cls">{{ t.text }}</span><template v-else>{{ t.text }}</template></template></code>
</template>
