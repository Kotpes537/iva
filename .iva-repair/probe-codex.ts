import { codexAuthHeaders, CODEX_BASE_URL } from '/root/iva/current/agent/lib/codex-auth.ts';
const headers = { ...await codexAuthHeaders(), 'Content-Type': 'application/json' };
const response = await fetch(`${CODEX_BASE_URL}/responses`, {
  method: 'POST', headers, signal: AbortSignal.timeout(30000),
  body: JSON.stringify({model:'gpt-5.6-luna', store:false, stream:false,
    instructions:'Reply briefly.',input:[{role:'user',content:'Reply OK.'}]}),
});
console.log(response.status, (await response.text()).slice(0,500));
