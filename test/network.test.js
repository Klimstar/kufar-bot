import test from 'node:test';
import assert from 'node:assert/strict';
import { pickAddress, route, isKufar } from '../network.js';

test('direct: выбирает физический интерфейс, не туннель/WSL', () => {
  const ip = (address) => [{ family: 'IPv4', internal: false, address }];
  const net = {
    'happ-default-tun': ip('10.0.0.3'),
    'vEthernet (WSL)': ip('10.0.0.4'),
    'Беспроводная сеть': ip('192.168.3.1'),
  };
  assert.equal(pickAddress(net, 'auto'), '192.168.3.1');
  assert.equal(pickAddress(net, 'default'), undefined);
  assert.throws(() => pickAddress(net, 'bad'));
  assert.equal(isKufar('notkufar.by'), false);
  assert.equal(isKufar('api.kufar.by'), true);
});
test('только локальный HTTPS-туннель к Куфару', async () => {
  const link = await route();
  try {
    const r = await fetch(link.server);
    assert.equal(r.status, 403);
  } finally {
    await link.close();
  }
});
