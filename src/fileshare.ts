import type { ImagePolicy } from './imagepolicy';

export function fileShareMessage(link: string, hasImage: boolean, key?: { label: string; own: boolean }, credential: 'passcode' | 'points' = 'passcode', policy?: ImagePolicy): string {
  const fileInput = 'choose the encrypted .vvfile attachment (or select "Paste Base64 encrypted file data" and paste the complete encrypted text)';
  if (hasImage) {
    const opening = `I sent you an encrypted file and a ${credential === 'points' ? 'point-locked' : 'passcode-protected'} file access image${key ? ` for key ${JSON.stringify(key.label)}` : ''}.${policy ? ` The image permits at most ${policy.loads} loads per browser-tab session${policy.expires ? ` and expires at ${new Date(policy.expires * 1000).toISOString()}` : ''}.` : ''}`;
    if (credential === 'points') return `${opening} Open ${link}, ${fileInput}, and select "Use a file key/access image" under Decryption key. Add the original key PNG, select the same photo points or outlined keypad buttons in the same order, then press Decrypt file. The image supplies the selection rules; zoom and Fit image are available. I will share the point order separately. The image contains this file's secret key; you do not need my private key or local passphrase. A public key alone cannot decrypt it. Keep the original PNG unchanged. Retry, session-load and expiry limits are local app rules, not protection against offline guessing.`;
    return `${opening} Open ${link}, ${fileInput}, and select "Use a file key/access image" under Decryption key. Add the original key PNG and enter the image passcode I shared separately, then press Decrypt file. You do not need the sender's private key or local key passphrase. The image contains this file's secret decryption key${key ? ' and a copy of the selected public key' : ''} and grants access to this file only. A public key alone cannot decrypt it. Send the original PNG without resizing or conversion.`;
  }
  const opening = key
    ? `I encrypted this file for ${key.own ? 'my saved key' : 'the saved recipient key'} ${JSON.stringify(key.label)}.`
    : 'I sent you an encrypted file.';
  return `${opening} You need the private key matching that public key; a different private key or a public-key image will not work. Open ${link}, ${fileInput}, select the matching saved private key under Decryption key and enter its local passphrase. No file access image is attached. If you do not have the matching private key, ask me to resend with a passcode-protected file access image or encrypt to your public key instead.`;
}
