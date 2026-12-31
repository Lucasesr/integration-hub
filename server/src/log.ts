// Log estruturado em JSON. Nunca registra corpos de requisição ou resposta, nem cabeçalhos.
type Level = 'info' | 'warn' | 'error';
export function log(level: Level, event: string, fields: Record<string, string | number | boolean | null> = {}): void {
  const line = JSON.stringify({ ts: new Date().toISOString(), level, event, ...fields });
  if (level === 'error') process.stderr.write(line + '\n');
  else process.stdout.write(line + '\n');
}
