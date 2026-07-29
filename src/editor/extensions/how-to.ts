import { Node, mergeAttributes } from '@tiptap/core';

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    howTo: {
      insertHowTo: () => ReturnType;
    };
    howToTitle: Record<string, never>;
    howToStep: Record<string, never>;
  }
}

export const HowToTitle = Node.create({
  name: 'howToTitle',
  content: 'inline*',
  defining: true,

  parseHTML() {
    return [{ tag: 'div[data-how-to-title]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, { 'data-how-to-title': '', class: 'nbp-howto-title' }), 0];
  },
});

export const HowToStep = Node.create({
  name: 'howToStep',
  content: 'block+',
  defining: true,

  parseHTML() {
    return [{ tag: 'div[data-how-to-step]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, { 'data-how-to-step': '', class: 'nbp-howto-step' }), 0];
  },
});

export const HowTo = Node.create({
  name: 'howTo',
  group: 'block',
  content: 'howToTitle howToStep+',
  defining: true,

  parseHTML() {
    return [{ tag: 'div[data-how-to]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, { 'data-how-to': '', class: 'nbp-howto' }), 0];
  },

  addCommands() {
    return {
      insertHowTo:
        () =>
        ({ chain }: any) => {
          return chain()
            .insertContent({
              type: 'howTo',
              content: [
                { type: 'howToTitle', content: [{ type: 'text', text: 'How to…' }] },
                {
                  type: 'howToStep',
                  content: [{ type: 'paragraph', content: [{ type: 'text', text: 'First step.' }] }],
                },
              ],
            })
            .run();
        },
    } as any;
  },
});
