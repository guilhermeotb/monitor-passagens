/**
 * Cliente minimo da Bot API, compartilhado pelo CLI de configuracao
 * (npm run telegram) e pelo bot do GitHub Actions (npm run bot).
 *
 * O envio de alerta mora em notifier.ts — la fica o registro de estado do
 * canal. Aqui so fica a chamada generica, sem estado.
 */
const API = 'https://api.telegram.org';

export interface Resposta<T> {
  ok: boolean;
  result?: T;
  description?: string;
}

export interface Chat {
  id: number | string;
  type: string;
  first_name?: string;
  title?: string;
}

export interface Message {
  chat: Chat;
  text?: string;
  /** Segundos desde a epoca Unix — o bot usa para nao reprocessar mensagem velha. */
  date?: number;
}

export interface Update {
  update_id: number;
  message?: Message;
  channel_post?: { chat: Chat };
}

export async function chamar<T>(token: string, metodo: string, corpo?: unknown): Promise<T> {
  const res = await fetch(`${API}/bot${token}/${metodo}`, {
    method: corpo ? 'POST' : 'GET',
    headers: corpo ? { 'Content-Type': 'application/json' } : undefined,
    body: corpo ? JSON.stringify(corpo) : undefined,
  });

  const dados = (await res.json()) as Resposta<T>;
  if (!dados.ok) {
    throw new Error(`${metodo}: ${dados.description ?? `HTTP ${res.status}`}`);
  }
  return dados.result as T;
}