'use strict';

/**
 * RfcClient.resolveConnectionParams outside BTP: an unreadable or missing destination falls back to fully configured
 * local settings, and a message-server destination is mapped or names what it lacks. Fake destination lookup and
 * placeholder connection values only; no SAP connection.
 */

const { RfcClient } = require('../../srv/integration/s4hana/RfcClient');

const noLoader = () => { throw Object.assign(new Error('not loaded in test'), { code: 'MODULE_NOT_FOUND' }); };
const LOCAL = {
  S4_RFC_DESTINATION_NAME: 'S4_RFC',
  NODE_ENV: 'development',
  S4_DESTINATION_URL: 'https://sap.example.invalid',
  S4_RFC_SYSNR: '00',
  S4_CLIENT: '100',
  S4_USERNAME: 'TEST_USER',
  S4_PASSWORD: 'placeholder-not-a-secret'
};
const resolve = (env, getDestination) => new RfcClient(env, noLoader, getDestination).resolveConnectionParams({ allowSystemCredentials: true });

describe('RfcClient destination fallback outside BTP', () => {
  test('an unreadable destination uses the local settings when they are complete', async () => {
    const params = await resolve(LOCAL, jest.fn(async () => { throw new Error('destination service down'); }));
    expect(params).toMatchObject({ ashost: 'sap.example.invalid', sysnr: '00', client: '100', user: 'TEST_USER' });
  });

  test('an unreadable destination without complete local settings is a 503 naming the destination', async () => {
    const { S4_PASSWORD: _omit, ...partial } = LOCAL;
    await expect(resolve(partial, jest.fn(async () => { throw new Error('destination service down'); })))
      .rejects.toMatchObject({ status: 503, message: "RFC destination 'S4_RFC' could not be read from the Destination service: destination service down" });
  });

  test('a destination that does not exist uses the local settings, or is a 503 without them', async () => {
    await expect(resolve(LOCAL, jest.fn(async () => null))).resolves.toMatchObject({ user: 'TEST_USER' });
    await expect(resolve({ S4_RFC_DESTINATION_NAME: 'S4_RFC', NODE_ENV: 'development' }, jest.fn(async () => null)))
      .rejects.toMatchObject({ status: 503, message: "RFC destination 'S4_RFC' not found in the Destination service" });
  });

  test('a message-server destination is mapped with gateway, pool, language and trace settings', async () => {
    const props = {
      mshost: 'ms.example.invalid', r3name: 'S4D', group: 'PUBLIC', msserv: '3600',
      'jco.client.client': '100', 'jco.client.user': 'TEST_USER', 'jco.client.passwd': 'placeholder-not-a-secret',
      gwhost: 'gw.example.invalid', gwserv: 'sapgw00', pool_capacity: '5', peak_limit: '10', lang: 'DE', trace: '1'
    };
    await expect(resolve({ S4_RFC_DESTINATION_NAME: 'S4_RFC', NODE_ENV: 'development' }, jest.fn(async () => ({ originalProperties: props }))))
      .resolves.toEqual({
        mshost: 'ms.example.invalid', r3name: 'S4D', group: 'PUBLIC', msserv: '3600', client: '100', user: 'TEST_USER',
        passwd: 'placeholder-not-a-secret', gwhost: 'gw.example.invalid', gwserv: 'sapgw00', pool_capacity: '5', peak_limit: '10', lang: 'DE', trace: '1'
      });
  });

  test('a message-server destination without r3name and group names both and never the password', async () => {
    const props = { 'jco.client.mshost': 'ms.example.invalid', 'jco.client.client': '100', 'jco.client.user': 'TEST_USER', 'jco.client.passwd': 'placeholder-not-a-secret' };
    const err = await resolve({ S4_RFC_DESTINATION_NAME: 'S4_RFC', NODE_ENV: 'development' }, jest.fn(async () => ({ originalProperties: props }))).catch((e) => e);
    expect(err).toMatchObject({ status: 503 });
    expect(err.message).toMatch(/lacks jco\.client\.r3name, jco\.client\.group/);
    expect(err.message).not.toMatch(/placeholder-not-a-secret|jco\.client\.passwd,/);
  });
});
