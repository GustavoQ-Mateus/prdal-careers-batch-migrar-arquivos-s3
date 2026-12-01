const assert = require('node:assert/strict');
const test = require('node:test');
const { criarEmissor, instrumentar } = require('../dist/sinais');

function conexaoFalsa() {
  const publicados = [];
  const canal = { on() {}, publish: (...argumentos) => publicados.push(argumentos) };
  const modelo = { on() {}, createChannel: async () => canal, close: async () => undefined };
  return { publicados, conectar: async () => modelo };
}

test('com a flag desligada nada e publicado', async () => {
  let conexoes = 0;
  const emissor = criarEmissor({ DEMO_GRAFO: '0', RABBITMQ_URL: 'amqp://x' }, async () => {
    conexoes += 1;
    throw new Error('nao deveria conectar');
  });

  emissor.emitir({ origem: 'batch', destino: 'postgres', tipo: 'interno' }, 'c1');
  await emissor.encerrar();

  assert.equal(conexoes, 0);
});

test('sem broker o emissor descarta e encerra sem erro', async () => {
  const emissor = criarEmissor({ DEMO_GRAFO: '1', RABBITMQ_URL: 'amqp://ninguem:nada@127.0.0.1:1/' });

  emissor.emitir({ origem: 'batch', destino: 'postgres', tipo: 'interno' }, 'c1');

  await assert.doesNotReject(emissor.encerrar());
});

test('com a flag ligada publica transiente na exchange de sinais', async () => {
  const { publicados, conectar } = conexaoFalsa();
  const emissor = criarEmissor({ DEMO_GRAFO: '1', RABBITMQ_URL: 'amqp://x' }, conectar);

  emissor.emitir({ origem: 'batch', destino: 'postgres', tipo: 'interno' }, 'corr-1');
  await emissor.encerrar();

  const [exchange, , corpo, opcoes] = publicados[0];
  assert.equal(exchange, 'prdal.demo.sinais');
  assert.equal(opcoes.persistent, false);
  assert.equal(JSON.parse(corpo.toString()).correlacaoId, 'corr-1');
});

test('instrumentar emite o status da chamada e repassa o erro', async () => {
  const { publicados, conectar } = conexaoFalsa();
  const emissor = criarEmissor({ DEMO_GRAFO: '1', RABBITMQ_URL: 'amqp://x' }, conectar);
  const porta = instrumentar({ async falhar() { throw new Error('fora'); } }, emissor, 'c1', { origem: 'batch', destino: 'postgres', tipo: 'interno' });

  await assert.rejects(porta.falhar(), /fora/);
  await emissor.encerrar();

  assert.equal(JSON.parse(publicados[0][2].toString()).status, 'erro');
});
