import type { Rgba } from './codeart';
import { openPayload, sealPayload, WrongPassphraseError } from './crypto';
import { MODE_STEGO } from './packet';
import { measurePointAccuracy } from './pointaccuracy';
import { pointPasscode, prepareTolerantPointLock, readPointImage, type ImagePoint, type PointEnvelope } from './pointlock';
import { PointPicker } from './pointpicker';

export function showPointAccuracy(image: Rgba): void {
  const dialog = document.createElement('dialog');
  dialog.className = 'help point-accuracy';
  dialog.setAttribute('aria-label', 'Test point accuracy');
  const header = document.createElement('div');
  header.className = 'help-head';
  const title = document.createElement('h2');
  title.textContent = 'Test point accuracy';
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'ghost small';
  close.textContent = 'Close';
  close.onclick = () => dialog.close();
  header.append(title, close);
  const instructions = document.createElement('p');
  const notice = document.createElement('p');
  notice.className = 'hint';
  notice.textContent = 'Practice only: this creates a dummy lock, not a secret or key. It does not use unlock attempts, change your real pattern, extend expiry, or change encryption tolerance. Older fixed-grid images must be recreated to gain tolerance.';
  const host = document.createElement('div');
  const results = document.createElement('div');
  results.setAttribute('role', 'status');
  const actions = document.createElement('div');
  actions.className = 'row';
  const next = document.createElement('button');
  next.type = 'button';
  next.className = 'primary';
  const restart = document.createElement('button');
  restart.type = 'button';
  restart.className = 'ghost';
  restart.textContent = 'Start new test';
  let original: ImagePoint[] = [];
  let envelope: PointEnvelope | undefined;
  let busy = false;
  let samples = 0;
  let worst: ReturnType<typeof measurePointAccuracy> | undefined;
  const picker = new PointPicker(host, () => {
    next.disabled = busy || (envelope ? picker.positions.length !== original.length : picker.positions.length < 6);
  }, { accuracyTest: false, regions: false });
  const start = () => {
    envelope = undefined;
    original = [];
    samples = 0;
    worst = undefined;
    picker.setBusy(false);
    picker.setImage(image);
    next.textContent = 'Hide pattern & repeat';
    next.disabled = true;
    instructions.textContent = 'Round 1: choose 6 to 16 memorable points, including any repeats, then hide the pattern. Use this same image to test the landmarks you intend to share.';
    results.replaceChildren();
  };
  restart.onclick = start;
  next.onclick = async () => {
    if (busy) return;
    busy = true;
    next.disabled = restart.disabled = true;
    picker.setBusy(true);
    try {
      if (!envelope) {
        original = picker.positions;
        const lock = await prepareTolerantPointLock(image, original);
        const packet = await sealPayload({ kind: 'text', text: 'Point accuracy practice' }, lock.passcode, MODE_STEGO);
        if (!dialog.open) return;
        envelope = readPointImage(lock.wrap(packet))!;
        picker.setImage(image, original.length, envelope);
        next.textContent = 'Measure repeat accuracy';
        instructions.textContent = `Round 2: repeat your ${original.length} points in order without the original markers. Try a different view size or zoom, as the recipient might.`;
      } else {
        const measured = measurePointAccuracy(original, picker.positions, envelope);
        let unlocked = true;
        try {
          await openPayload(envelope.packet, pointPasscode(envelope, picker.cells));
        } catch (error) {
          if (!(error instanceof WrongPassphraseError)) throw error;
          unlocked = false;
        }
        if (!dialog.open) return;
        samples++;
        if (!worst || measured.maximum > worst.maximum) worst = measured;
        const summary = document.createElement('p');
        summary.textContent = `Actual dummy decryption at the current nominal ±3.125% tolerance: ${unlocked ? 'PASS' : 'FAIL'}. This round's largest error: ${measured.maximum.toFixed(2)}%. Worst of ${samples} round(s): ${worst.maximum.toFixed(2)}%. ${worst.suggestedPercent === undefined ? 'A suggested next test would exceed 10%. Try clearer landmarks, zoom, and check the order.' : `Suggested next tolerance to evaluate: ±${worst.suggestedPercent}% (the worst sample plus at least 0.5 percentage points of margin).`}`;
        const units = document.createElement('p');
        units.className = 'hint';
        units.textContent = 'X error is % of the whole displayed image width; Y error is % of its height, not % of the viewport. Every ordered step must pass. Trial columns use ideal centered boxes; encoded alignment can shift the 3.125% boundary by up to 0.013 percentage points. A larger area weakens the pattern; one practice round cannot establish a reliable default.';
        const table = document.createElement('table');
        const heading = table.createTHead().insertRow();
        for (const label of ['Step', 'X error', 'Y error', 'Current lock']) {
          const th = document.createElement('th');
          th.textContent = label;
          heading.append(th);
        }
        const body = table.createTBody();
        measured.errors.forEach((error, index) => {
          const row = body.insertRow();
          for (const value of [String(index + 1), `${error.x.toFixed(2)}%`, `${error.y.toFixed(2)}%`, error.accepted ? 'Pass' : 'Fail']) row.insertCell().textContent = value;
        });
        const trials = document.createElement('p');
        trials.textContent = `This round's trial tolerances (steps passing): ${measured.trials.map((trial) => `±${trial.percent}%: ${trial.passed}/${original.length}`).join('; ')}.`;
        results.replaceChildren(summary, table, trials, units);
        picker.reset();
        instructions.textContent = 'Repeat the pattern again to collect another sample, or start a new test. Your real image and pattern are unchanged.';
      }
    } catch (error) {
      results.textContent = `Practice test failed: ${error instanceof Error ? error.message : String(error)}. Start a new test to try again.`;
    } finally {
      busy = false;
      picker.setBusy(false);
      restart.disabled = false;
      next.disabled = envelope ? picker.positions.length !== original.length : picker.positions.length < 6;
    }
  };
  actions.append(next, restart);
  dialog.append(header, instructions, notice, host, actions, results);
  dialog.addEventListener('close', () => { picker.dispose(); dialog.remove(); }, { once: true });
  document.body.append(dialog);
  dialog.showModal();
  start();
}
