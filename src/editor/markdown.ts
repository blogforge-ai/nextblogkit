import type { BlockContent } from '../lib/types';

export function renderBlocksToMarkdown(doc: { type: string; content?: BlockContent[] }): string {
  if (!doc.content) return '';
  return doc.content.map((n) => renderBlock(n)).filter(Boolean).join('\n\n').trim() + '\n';
}

function renderBlock(node: BlockContent): string {
  switch (node.type) {
    case 'paragraph': return inline(node);
    case 'heading': return `${'#'.repeat((node.attrs?.level as number) || 2)} ${inline(node)}`;
    case 'bulletList': return (node.content || []).map((li) => `- ${listItem(li)}`).join('\n');
    case 'orderedList': return (node.content || []).map((li, i) => `${i + 1}. ${listItem(li)}`).join('\n');
    case 'taskList': return (node.content || []).map((li) => `- [${li.attrs?.checked ? 'x' : ' '}] ${listItem(li)}`).join('\n');
    case 'blockquote': return (node.content || []).map((c) => `> ${renderBlock(c)}`).join('\n');
    case 'codeBlock': return `\`\`\`${(node.attrs?.language as string) || ''}\n${textContent(node)}\n\`\`\``;
    case 'image': return `![${(node.attrs?.alt as string) || ''}](${(node.attrs?.src as string) || ''})`;
    case 'horizontalRule': return '---';
    case 'table': return renderTable(node);
    case 'callout': return (node.content || []).map(renderBlock).join('\n\n');
    case 'faq': return (node.content || []).map(renderBlock).join('\n\n');
    case 'faqItem': {
      const q = node.content?.find((c) => c.type === 'faqQuestion');
      const a = node.content?.find((c) => c.type === 'faqAnswer');
      return `**Q: ${q ? inline(q) : ''}**\n\nA: ${a ? (a.content || []).map(renderBlock).join('\n\n') : ''}`;
    }
    case 'howTo': {
      const title = node.content?.find((c) => c.type === 'howToTitle');
      const steps = (node.content || []).filter((c) => c.type === 'howToStep');
      return [
        title ? `### ${inline(title)}` : '',
        ...steps.map((s, i) => `${i + 1}. ${(s.content || []).map(renderBlock).join(' ')}`),
      ].filter(Boolean).join('\n');
    }
    case 'tableOfContents': case 'embed': case 'html': return '';
    default:
      // Unknown block: never throw, never lose the words. Render children if
      // present, else the node's own text.
      if (node.content) return node.content.map(renderBlock).filter(Boolean).join('\n\n');
      return textContent(node);
  }
}

function inline(node: BlockContent): string {
  if (!node.content) return '';
  return node.content.map((child) => {
    if (child.type === 'text') {
      let text = child.text || '';
      if (child.marks) {
        for (const mark of child.marks) {
          switch (mark.type) {
            case 'bold':
              text = `**${text}**`;
              break;
            case 'italic':
              text = `*${text}*`;
              break;
            case 'strike':
              text = `~~${text}~~`;
              break;
            case 'code':
              text = `\`${text}\``;
              break;
            case 'link': {
              const href = mark.attrs?.href as string || '';
              text = `[${text}](${href})`;
              break;
            }
          }
        }
      }
      return text;
    } else if (child.type === 'hardBreak') {
      return '\n';
    } else {
      return renderBlock(child);
    }
  }).join('');
}

function listItem(li: BlockContent): string {
  if (!li.content) return '';
  return li.content.map((child) => {
    if (child.type === 'paragraph') {
      return inline(child);
    } else if (child.type === 'bulletList' || child.type === 'orderedList') {
      const rendered = renderBlock(child);
      return '\n' + rendered.split('\n').map((line) => `  ${line}`).join('\n');
    } else {
      return renderBlock(child);
    }
  }).join(' ');
}

function textContent(node: BlockContent): string {
  if (node.text) return node.text;
  if (!node.content) return '';
  return node.content.map(textContent).join('');
}

function renderTable(node: BlockContent): string {
  if (!node.content || node.content.length === 0) return '';

  const rows = node.content.filter((row) => row.type === 'tableRow');
  if (rows.length === 0) return '';

  const headerRow = rows[0];
  const headerCells = headerRow.content || [];
  const headerCount = headerCells.length;

  const headerMarkdown = `| ${headerCells.map((cell) => inline(cell)).join(' | ')} |`;
  const separatorMarkdown = `| ${Array(headerCount).fill('---').join(' | ')} |`;

  const bodyRows = rows.slice(1).map((row) => {
    const cells = row.content || [];
    return `| ${cells.map((cell) => inline(cell)).join(' | ')} |`;
  }).join('\n');

  return [headerMarkdown, separatorMarkdown, bodyRows].filter(Boolean).join('\n');
}
