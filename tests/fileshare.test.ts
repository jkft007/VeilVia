import { describe, expect, it } from 'vitest';
import { fileShareMessage } from '../src/fileshare';

const link = 'https://example.test/VeilVia/#files/decrypt';

describe('recipient instructions for encrypted files', () => {
  it('does not tell recipients a sender-owned key is theirs or claim public keys decrypt', () => {
    const message = fileShareMessage(link, false, { label: 'My sender key', own: true });
    expect(message).toContain('public half of my saved key "My sender key"');
    expect(message).not.toContain('encrypted to your public key');
    expect(message).toContain('private key matching that public key');
    expect(message).toContain('No file access image is attached');
    expect(message).toContain('ask me to resend');
    expect(message).toContain(link);
  });

  it('names a contact key without claiming the sender owns its private key', () => {
    const message = fileShareMessage(link, false, { label: 'Receiver', own: false });
    expect(message).toContain('saved recipient public key "Receiver"');
    expect(message).not.toContain('my saved key');
    expect(message).toContain('matching saved private key');
  });

  it.each([undefined, { label: 'Sender', own: true }, { label: 'Recipient', own: false }])('describes image-based access without requiring a private key (%j)', (key) => {
    const message = fileShareMessage(link, true, key);
    expect(message).toContain('"Use a file key/access image"');
    expect(message).toContain('image passcode I shared separately');
    expect(message).toContain("do not need the sender's private key or local key passphrase");
    expect(message).toContain("this file's secret decryption key");
    expect(message).toContain('grants access to this file only');
    expect(message).toContain('Base64');
    expect(message).toContain(link);
    expect(message).not.toContain('No file access image');
  });

  it('tells point-lock recipients to repeat the image regions instead of entering a typed code', () => {
    const message = fileShareMessage(link, true, { label: 'Sender', own: true }, 'points');
    expect(message).toContain('select the same grid regions in the same order');
    expect(message).toContain('point order separately');
    expect(message).not.toContain('enter the image passcode');
    expect(message).toContain('do not need my private key');
  });
});
