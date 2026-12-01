import { describe, expect, it } from 'vitest';
import { looksOnly } from './WorkflowCheck';

describe('workflows tried after a crawl', () => {
  it('only those that look — never one that adds, changes, sends or removes', () => {
    for (const title of ['Open the cart and review its contents', 'View the details of a product', 'Find a gadget on the Gadgets page', 'Check leave requests'])
      expect(looksOnly({ title })).toBe(true);
    for (const title of ['Add a new practice member', 'Open a product and add it to the cart', 'Edit an existing practice member', 'Delete a station', 'Open the invoice and send it', 'Book an appointment'])
      expect(looksOnly({ title })).toBe(false);
    expect(looksOnly({ title: 'Members', trigger: 'open members and deactivate jane' })).toBe(false);
  });
});
