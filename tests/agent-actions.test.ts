// The agent's actions on a login form (seen on Netflix on 4 Dec 2026: a sign-in page headed "Cancel membership" with a
// "Finish Cancellation" button). The agent must wait for the owner to log in, never ask to click that button.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium, type Browser, type Page } from 'playwright';
import { asksLogin, choose, click, look, MAX_OPTIONS, TEXT_PIECE, type ActionCtx, type ClickAsk } from '../src/agent/actions.js';
import { choiceNeedsOwnerApproval } from '../src/agent/gate.js';

let browser: Browser, page: Page;
beforeAll(async () => { browser = await chromium.launch(); page = await browser.newPage(); });
afterAll(async () => { await browser?.close(); });

const LOGIN_FORM = `<h1>Cancel membership</h1><form><input type="email" aria-label="Email"><input type="password" aria-label="Password">
  <button type="button" onclick="document.title='submitted'">Finish Cancellation</button></form><a href="#help">Help</a>`;

function ctx() {
  const logs: Record<string, unknown>[] = [], asked: string[] = [];
  const c: ActionCtx = { log: (e) => logs.push(e), askOwner: async (q) => { asked.push(q.name); return true; } };
  return { c, logs, asked };
}

describe('agent actions on a login form', () => {
  it('look adds the LOGIN PAGE note, and only when a password field is visible', async () => {
    await page.setContent(LOGIN_FORM);
    expect(await asksLogin(page)).toBe(true);
    expect(await look(page, ctx().c)).toContain('LOGIN PAGE');
    await page.setContent('<h1>Account</h1><button>Cancel membership</button><input type="password" style="display:none">');
    expect(await asksLogin(page)).toBe(false);
    expect(await look(page, ctx().c)).not.toContain('LOGIN PAGE');
  }, 30_000);

  it('a click that needs approval is neither asked for nor made on a login form; the agent is told to wait', async () => {
    await page.setContent(LOGIN_FORM);
    const { c, logs, asked } = ctx();
    const out = await click(page, 'Finish Cancellation', 'Proceed to cancel the subscription.', c);
    expect(out).toContain('call `wait`');
    expect(asked).toEqual([]);
    expect(await page.title()).not.toBe('submitted');
    expect(logs.at(-1)).toMatchObject({ kind: 'refused', why: 'login page' });
  }, 30_000);

  it('on a page without a password field the same button still goes to the owner', async () => {
    await page.setContent('<h1>Cancel membership</h1><button type="button" onclick="document.title=\'submitted\'">Finish Cancellation</button>');
    const { c, asked } = ctx();
    await click(page, 'Finish Cancellation', 'Proceed to cancel the subscription.', c);
    expect(asked).toEqual(['Finish Cancellation']);
    expect(await page.title()).toBe('submitted');
  }, 30_000);
});

// A cancel survey: a reason must be chosen (radio, dropdown, checkbox) before "Continue". The agent may choose, never type.
const SURVEY = `<h1>Why are you leaving?</h1><p>Tell us before you go.</p>
  <p>${'Long legal text. '.repeat(30)}</p>
  <fieldset><legend>Reason</legend>
    <label><input type="radio" name="r" value="price"> Too expensive</label>
    <label><input type="radio" name="r" value="other"> Other</label></fieldset>
  <label>Main reason <select id="sel"><option>Pick one</option><option>I don't use it enough</option><option>Too expensive</option></select></label>
  <label><input type="checkbox" id="cb"> I understand my plan ends</label>
  <label><input type="checkbox" checked> Keep my profile</label>
  <label>Comment <input id="comment" value="typed secret comment"></label>
  <label>Password <input type="password" style="display:none" value="hunter2"></label>
  <label>Notes <textarea>typed secret notes</textarea></label>
  <div contenteditable="true">typed secret editable</div>
  <div role="status">Your plan ends on 4 January 2027.</div>
  <div role="alert" hidden>Hidden alert</div>
  <button type="button">Continue</button>`;

function gated(answer = true) {
  const logs: Record<string, unknown>[] = [], asked: ClickAsk[] = [];
  const c: ActionCtx = { log: (e) => logs.push(e), askOwner: async (q) => { asked.push(q); return answer; } };
  return { c, logs, asked };
}

describe('what the agent sees of a page', () => {
  it('lists radio buttons, checkboxes and dropdown options with their state, and headings, messages and short paragraphs; never field values', async () => {
    await page.setContent(SURVEY);
    await page.locator('#comment').fill('typed by the owner');
    const out = await look(page, ctx().c);
    for (const line of ['radio "Too expensive"', 'radio "Other"', 'combobox "Main reason"', '  option "Pick one" [selected]', '  option "I don\'t use it enough"',
      'checkbox "I understand my plan ends"', 'checkbox "Keep my profile" [checked]', 'button "Continue"',
      'heading: Why are you leaving?', 'text: Tell us before you go.', 'status: Your plan ends on 4 January 2027.']) expect(out).toContain(line);
    for (const secret of ['typed', 'secret', 'hunter2', 'Long legal text', 'Hidden alert']) expect(out).not.toContain(secret);
    expect(out).toContain('PAGE TEXT (headings and short messages):');
  }, 30_000);

  it('caps the options of a long dropdown and the length of a heading', async () => {
    await page.setContent(`<h1>${'x'.repeat(500)}</h1><label>Country <select>${Array.from({ length: 50 }, (_, i) => `<option>C${i}</option>`).join('')}</select></label>`);
    const out = await look(page, ctx().c);
    expect(out.match(/^ {2}option /gm)).toHaveLength(MAX_OPTIONS);
    expect(out).toContain(`  (${50 - MAX_OPTIONS} more options)`);
    expect(out).toContain(`heading: ${'x'.repeat(TEXT_PIECE - 1)}…`);
    expect(out).not.toContain('x'.repeat(TEXT_PIECE));
  }, 30_000);
});

describe('choose: radio buttons, dropdowns and checkboxes, gated by the owner', () => {
  it('every choice needs the owner (gate.ts)', () => {
    for (const [l, o] of [['Other', ''], ['Reason', 'Too expensive'], ['Back', ''], ['Skip', '']]) expect(choiceNeedsOwnerApproval(l!, o)).toBe(true);
  });

  it('radio: asks the owner first (kind choose), then checks it and shows the page again', async () => {
    await page.setContent(SURVEY);
    const { c, logs, asked } = gated();
    const out = await choose(page, 'Other', '', 'A neutral reason to go on.', c);
    expect(asked).toEqual([{ name: 'Other', why: 'A neutral reason to go on.', page: 'blank', kind: 'choose', option: '' }]);
    expect(await page.getByRole('radio', { name: 'Other' }).isChecked()).toBe(true);
    expect(out).toContain('radio "Other" [checked]');
    expect(logs.at(-1)).toMatchObject({ kind: 'choose', name: 'Other', option: '' });
  }, 30_000);

  it('dropdown: picks the option by its visible text after a yes; an unknown option is refused without asking', async () => {
    await page.setContent(SURVEY);
    const { c, asked } = gated();
    const out = await choose(page, 'Main reason', "I don't use it enough", 'Neutral.', c);
    expect(asked.map((q) => [q.name, q.option])).toEqual([['Main reason', "I don't use it enough"]]);
    expect(await page.locator('#sel').evaluate((e) => (e as HTMLSelectElement).value)).toBe("I don't use it enough");
    expect(out).toContain(`option "I don't use it enough" [selected]`);
    const bad = await choose(page, 'Main reason', 'Moving abroad', 'x', c);
    expect(bad).toContain('no such option');
    expect(asked).toHaveLength(1);
    const native = await choose(page, 'Too expensive', '', 'x', c);   // the radio of that name exists, so this checks the radio
    expect(native).toContain('radio "Too expensive" [checked]');
  }, 30_000);

  it('an option of a dropdown named without its dropdown is explained, not clicked', async () => {
    await page.setContent('<label>Reason <select><option>Pick one</option><option>Moving</option></select></label>');
    const { c, asked } = gated();
    expect(await choose(page, 'Moving', '', 'x', c)).toContain("dropdown's name");
    expect(asked).toEqual([]);
  }, 30_000);

  it('checkbox: checked after a yes; one already checked is not asked about (choose never unchecks)', async () => {
    await page.setContent(SURVEY);
    const { c, asked } = gated();
    await choose(page, 'I understand my plan ends', '', 'Required to continue.', c);
    expect(await page.locator('#cb').isChecked()).toBe(true);
    const again = await choose(page, 'Keep my profile', '', 'x', c);
    expect(again).toContain('already chosen');
    expect(await page.getByRole('checkbox', { name: 'Keep my profile' }).isChecked()).toBe(true);
    expect(asked.map((q) => q.name)).toEqual(['I understand my plan ends']);
  }, 30_000);

  it('the owner says no: nothing is chosen and the agent is told to finish', async () => {
    await page.setContent(SURVEY);
    const { c, logs } = gated(false);
    const out = await choose(page, 'Other', '', 'x', c);
    expect(out).toContain('did not allow choosing "Other"');
    expect(await page.getByRole('radio', { name: 'Other' }).isChecked()).toBe(false);
    expect(logs.at(-1)).toMatchObject({ kind: 'refused', why: 'the owner did not allow this choice' });
  }, 30_000);

  it('refused without asking: on a stop page, on a login form, and for a name that is not on the page', async () => {
    await page.setContent(SURVEY);
    let g = gated();
    expect(await choose(page, 'Other', '', 'x', { ...g.c, stop: /^blank$/ })).toContain('HARD STOP');
    expect(await choose(page, 'Nope', '', 'x', g.c)).toContain('no such radio button, checkbox or option');
    expect(g.asked).toEqual([]);
    await page.setContent('<form><input type="email" aria-label="Email"><input type="password" aria-label="Password"><label><input type="checkbox"> Remember me</label></form>');
    g = gated();
    expect(await choose(page, 'Remember me', '', 'x', g.c)).toContain('call `wait`');
    expect(await page.getByRole('checkbox', { name: 'Remember me' }).isChecked()).toBe(false);
    expect(g.asked).toEqual([]);
  }, 30_000);

  it('a custom (ARIA) dropdown: opens it, then clicks the option in the list it controls', async () => {
    await page.setContent(`<div role="combobox" aria-label="Reason" aria-controls="lb" aria-expanded="false" tabindex="0" onclick="document.getElementById('lb').hidden=false;this.setAttribute('aria-expanded','true')">Pick one</div>
      <ul role="listbox" id="lb" hidden><li role="option" onclick="document.title=this.textContent">Too expensive</li><li role="option">Other</li></ul>`);
    const { c } = gated();
    await choose(page, 'Reason', 'Too expensive', 'x', c);
    expect(await page.title()).toBe('Too expensive');
  }, 30_000);

  it('a custom dropdown never clicks an option of the same name in another list on the page', async () => {
    const LISTS = `<ul role="listbox" aria-label="Keep my data?"><li role="option" onclick="document.title='wrong list'">Yes</li><li role="option">No</li></ul>
      <div role="combobox" aria-label="Reason" aria-controls="r-lb" tabindex="0" onclick="document.getElementById('r-lb').hidden=false">Pick one</div>
      <ul role="listbox" id="r-lb" hidden><li role="option" onclick="document.title='reason yes'">Yes</li></ul>`;
    await page.setContent(LISTS);
    const g = gated();
    expect(await choose(page, 'Reason', 'Yes', 'x', g.c)).not.toContain('Could not');
    expect(await page.title()).toBe('reason yes');                         // the earlier "Keep my data?" list comes first on the page, but is not the one asked for
    expect(g.logs.at(-1)).toMatchObject({ kind: 'choose', name: 'Reason', option: 'Yes' });
    // a listbox: its own options only
    await page.setContent(LISTS.replace('aria-label="Keep my data?"', 'aria-label="Other list"') + '<ul role="listbox" aria-label="Pause instead?"><li role="option" onclick="document.title=\'pause yes\'">Yes</li></ul>');
    await choose(page, 'Pause instead?', 'Yes', 'x', gated().c);
    expect(await page.title()).toBe('pause yes');
    // a combobox that names no popup, with "Yes" only in another list: refused, nothing clicked
    await page.setContent(`<ul role="listbox" aria-label="Keep my data?"><li role="option" onclick="document.title='wrong list'">Yes</li></ul>
      <div role="combobox" aria-label="Reason" tabindex="0">Pick one</div>`);
    const r = gated();
    expect(await choose(page, 'Reason', 'Yes', 'x', r.c)).toContain('that dropdown has no such option');
    expect(await page.title()).not.toBe('wrong list');
    expect(r.logs.at(-1)).toMatchObject({ kind: 'refused', why: 'no such option in that dropdown' });
  }, 60_000);

  it('without an owner gate (guarded flows) a choice is made, but never on the stop page', async () => {
    await page.setContent(SURVEY);
    const logs: Record<string, unknown>[] = [];
    await choose(page, 'Other', '', 'x', { log: (e) => logs.push(e) });
    expect(await page.getByRole('radio', { name: 'Other' }).isChecked()).toBe(true);
    await choose(page, 'Too expensive', '', 'x', { log: (e) => logs.push(e), stop: /.*/ });
    expect(await page.getByRole('radio', { name: 'Too expensive' }).isChecked()).toBe(false);
  }, 30_000);
});
