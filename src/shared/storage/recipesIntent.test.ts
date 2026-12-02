import { describe, expect, it } from 'vitest';
import { intentKey, onlyMoves, type RecipeStep } from './recipes';

const step = (tool: string, label: string, name = ''): RecipeStep => ({ tool, args: {}, label, ...(name ? { target: { role: 'link', name } } : {}) });

describe('a request said another way', () => {
  it('is the same intent', () => {
    const k = intentKey('Open practice members');
    for (const r of ['Go to the Practice members list', 'Go to the Practice members page', 'please open practice members.', 'Take me to practice members', 'Can you show me the practice members page?', 'navigate to Practice Members']) expect(intentKey(r)).toBe(k);
  });
  it('keeps what makes it another task', () => {
    expect(intentKey('Add a practice member')).not.toBe(intentKey('Open practice members'));
    expect(intentKey('Open invoices')).not.toBe(intentKey('Open practice members'));
  });
});

describe('a replay that needs no model', () => {
  it('only moves around, asks nothing', () => {
    const moves = { steps: [step('open_menu', 'Opening “Care”'), step('click', 'Clicking “Practice members”', 'Practice members')] };
    expect(onlyMoves(moves, 'Open practice members')).toBe(true);
    expect(onlyMoves(moves, 'How many practice members are there?')).toBe(false);
    expect(onlyMoves({ steps: [...moves.steps, step('type', 'Typing “Jane”')] }, 'Find Jane')).toBe(false);
    expect(onlyMoves({ steps: [step('click', 'Clicking “Save”', 'Save')] }, 'Save it')).toBe(false);
    expect(onlyMoves({ steps: [] }, 'Open x')).toBe(false);
  });
});

describe('what the benchmark caught', () => {
  it('a question in the middle still needs the model', () => {
    expect(onlyMoves({ steps: [step('click', 'Clicking “Start”', 'Start')] }, 'Click Start and tell me the text that appears after loading')).toBe(false);
  });
  it('a tick box is not a move', () => {
    expect(onlyMoves({ steps: [{ tool: 'click', args: {}, label: 'Clicking “checkbox 1”', target: { role: 'checkbox', name: 'checkbox 1' } }] }, 'Tick both checkboxes')).toBe(false);
  });
});
