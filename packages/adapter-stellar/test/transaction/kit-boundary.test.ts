// @vitest-environment node
/**
 * SF-1 Tests, INV-20: the wallet kit 1.9.5 parses and signs with `@stellar/stellar-base`
 * 14.1.0 while the adapter builds and submits with SDK 16. Only XDR strings cross. A real
 * protocol-30 Soroban transaction (prepared on Stellar Testnet by SDK 16.4.1, never signed
 * or submitted) must survive that trip byte for byte, and SDK 16 must read back the same
 * hash and a valid signature.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as base14 from '@stellar/stellar-base';
import * as sdk from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';

const fixture: { xdr: string; network: string; protocolVersion: number } = JSON.parse(
  readFileSync(
    join(__dirname, '..', 'sf1', 'fixtures', 'prepared-sac-transfer.protocol-30.testnet.json'),
    'utf8'
  )
);
const walletKey = base14.Keypair.random();

/** The guard eoa.ts and relayer.ts apply to what the wallet returns. */
const isPlainTransaction = (tx: object) => 'memo' in tx && 'sequence' in tx;

describe('INV-20: strings across the kit; base 14 and SDK 16 agree on protocol-30 transactions', () => {
  it('INV-20 setup: the fixture is a protocol-30 Soroban transaction with soroban data', () => {
    expect(fixture.protocolVersion).toBe(30);
    const tx = sdk.TransactionBuilder.fromXDR(fixture.xdr, fixture.network);
    expect(isPlainTransaction(tx)).toBe(true);
    expect(
      sdk.xdr.TransactionEnvelope.fromXDR(fixture.xdr, 'base64').v1().tx().ext().switch()
    ).toBe(1);
  });

  it('INV-20 happy: base 14 parses and re-encodes the SDK 16 transaction byte-identically', () => {
    const parsed = base14.TransactionBuilder.fromXDR(fixture.xdr, fixture.network);

    expect(parsed.toXDR()).toBe(fixture.xdr);
    expect(parsed.hash().toString('hex')).toBe(
      sdk.TransactionBuilder.fromXDR(fixture.xdr, fixture.network).hash().toString('hex')
    );
  });

  it('INV-20 happy: signed in base 14, read back by SDK 16 with the same hash and a valid signature', () => {
    const inWallet = base14.TransactionBuilder.fromXDR(fixture.xdr, fixture.network);
    inWallet.sign(walletKey);
    const signedXdr = inWallet.toXDR();

    const readBack = sdk.TransactionBuilder.fromXDR(signedXdr, fixture.network);

    expect(isPlainTransaction(readBack)).toBe(true);
    const tx = readBack as sdk.Transaction;
    expect(
      tx.hash().equals(sdk.TransactionBuilder.fromXDR(fixture.xdr, fixture.network).hash())
    ).toBe(true);
    expect(tx.signatures).toHaveLength(1);
    expect(
      sdk.Keypair.fromPublicKey(walletKey.publicKey()).verify(
        tx.hash(),
        tx.signatures[0].signature()
      )
    ).toBe(true);
  });

  it('INV-20 failure: the guard rejects a fee-bump built by SDK 16 and accepts the plain one', () => {
    const inner = sdk.TransactionBuilder.fromXDR(fixture.xdr, fixture.network) as sdk.Transaction;
    const feeBump = sdk.TransactionBuilder.buildFeeBumpTransaction(
      sdk.Keypair.random().publicKey(),
      '1000',
      inner,
      fixture.network
    );

    const roundTripped = sdk.TransactionBuilder.fromXDR(feeBump.toXDR(), fixture.network);

    expect(isPlainTransaction(inner)).toBe(true);
    expect(isPlainTransaction(roundTripped)).toBe(false);
  });

  it('INV-20 boundary: the same parse in the other direction (base 14 → SDK 16) is also byte-identical', () => {
    const fromBase = base14.TransactionBuilder.fromXDR(fixture.xdr, fixture.network).toXDR();
    expect(sdk.TransactionBuilder.fromXDR(fromBase, fixture.network).toXDR()).toBe(fixture.xdr);
  });
});
