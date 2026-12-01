import { randomUUID } from 'node:crypto';
import { connect, type Channel, type ChannelModel } from 'amqplib';

export const EXCHANGE_SINAIS = 'prdal.demo.sinais';
export const HEADER_CORRELACAO = 'x-correlacao-id';
const VALIDADE_SINAL_MS = 10_000;
const TEMPO_CONEXAO_MS = 2_000;
const PRAZO_DESCARGA_MS = 2_000;

type Env = Record<string, string | undefined>;
type Conectar = (url: string, opcoes: { timeout: number }) => Promise<ChannelModel>;

export interface NovoSinal {
  origem: string;
  destino: string;
  tipo: 'http' | 'mensagem' | 'llm' | 'interno';
  rota?: string;
  status?: number | 'ok' | 'erro';
  duracaoMs?: number;
}

export interface Emissor {
  emitir(novo: NovoSinal, correlacaoId: string): void;
  descarregar(): Promise<void>;
  encerrar(): Promise<void>;
}

export function criarEmissor(env: Env = process.env, conectar: Conectar = connect): Emissor {
  const url = env.RABBITMQ_URL?.trim();
  const ligado = env.DEMO_GRAFO?.trim() === '1' && Boolean(url);
  const pendentes = new Set<Promise<void>>();
  let modelo: ChannelModel | null = null;
  let canal: Promise<Channel | null> | null = null;

  function obterCanal(): Promise<Channel | null> {
    canal ??= conectar(url!, { timeout: TEMPO_CONEXAO_MS })
      .then(async (novo) => {
        modelo = novo;
        novo.on('error', () => undefined);
        novo.on('close', () => {
          modelo = null;
          canal = null;
        });
        const aberto = await novo.createChannel();
        aberto.on('error', () => undefined);
        return aberto;
      })
      .catch(() => null);
    return canal;
  }

  return {
    emitir(novo, correlacaoId) {
      if (!ligado) return;
      const sinal = { ...novo, id: randomUUID(), ocorridoEm: new Date().toISOString(), correlacaoId };
      const envio = obterCanal()
        .then((aberto) => {
          aberto?.publish(EXCHANGE_SINAIS, '', Buffer.from(JSON.stringify(sinal)), {
            persistent: false,
            expiration: String(VALIDADE_SINAL_MS),
            contentType: 'application/json',
            headers: { mensagemId: sinal.id, correlacaoId, ocorridoEm: sinal.ocorridoEm },
          });
        })
        .catch(() => undefined);
      pendentes.add(envio);
      void envio.finally(() => pendentes.delete(envio));
    },
    async descarregar() {
      let relogio: NodeJS.Timeout | undefined;
      const prazo = new Promise<void>((resolver) => {
        relogio = setTimeout(resolver, PRAZO_DESCARGA_MS);
      });
      await Promise.race([Promise.all(pendentes), prazo]);
      clearTimeout(relogio);
    },
    async encerrar() {
      await this.descarregar();
      await modelo?.close().catch(() => undefined);
    },
  };
}

export function instrumentar<T extends object>(
  alvo: T,
  emissor: Emissor,
  correlacaoId: string,
  base: Omit<NovoSinal, 'status' | 'duracaoMs' | 'rota'>,
): T {
  return new Proxy(alvo, {
    get(objeto, nome, receptor) {
      const valor = Reflect.get(objeto, nome, receptor);
      if (typeof valor !== 'function') return valor;
      return async (...argumentos: unknown[]) => {
        const inicio = Date.now();
        const rota = String(nome);
        try {
          const resultado = await valor.apply(objeto, argumentos);
          emissor.emitir({ ...base, rota, status: 'ok', duracaoMs: Date.now() - inicio }, correlacaoId);
          return resultado;
        } catch (erro) {
          emissor.emitir({ ...base, rota, status: 'erro', duracaoMs: Date.now() - inicio }, correlacaoId);
          throw erro;
        }
      };
    },
  });
}
