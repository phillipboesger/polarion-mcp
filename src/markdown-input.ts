import MarkdownIt from 'markdown-it';

const markdown = new MarkdownIt({ html: false }).disable('image');
const defaultLinkOpen = markdown.renderer.rules.link_open ?? ((tokens, index, options, _env, renderer) => renderer.renderToken(tokens, index, options));
const defaultLinkClose = markdown.renderer.rules.link_close ?? ((tokens, index, options, _env, renderer) => renderer.renderToken(tokens, index, options));

markdown.renderer.rules.link_open = (tokens, index, options, env, renderer) => {
  const token = tokens[index]!;
  const href = String(token.attrGet('href') ?? '');
  if (!/^polarion:/i.test(href)) return defaultLinkOpen(tokens, index, options, env, renderer);
  const match = /^polarion:([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/i.exec(href);
  // A label can hold an autolink, so match the closing token by nesting depth.
  let close = index + 1;
  for (let depth = 0; close < tokens.length; close++) {
    if (tokens[close]!.type === 'link_open') depth++;
    else if (tokens[close]!.type === 'link_close' && depth-- === 0) break;
  }
  if (tokens[close]) tokens[close]!.meta = { ...tokens[close]!.meta, polarion: true };
  // Not a Work Item id: keep the label as plain text, without a link.
  if (!match) return '';
  // A Polarion link is an empty span; suppress its visible Markdown label.
  for (let i = index + 1; i < close; i++) { tokens[i]!.type = 'text'; tokens[i]!.content = ''; }
  return `<span class="polarion-rte-link" data-type="workItem" data-scope="${markdown.utils.escapeHtml(match[1]!)}" data-item-id="${markdown.utils.escapeHtml(match[2]!)}" data-option-id="long"></span>`;
};
markdown.renderer.rules.link_close = (tokens, index, options, env, renderer) => tokens[index]!.meta?.polarion ? '' : defaultLinkClose(tokens, index, options, env, renderer);

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Convert direct rich-text attributes without changing the caller's request. */
export function convertMarkdownRequestBody(body: unknown): { body: unknown; converted: boolean } {
  let converted = false;
  let total = 0;
  const resource = (value: unknown): unknown => {
    if (!object(value) || !('data' in value)) return value;
    const items = Array.isArray(value.data) ? value.data : [value.data];
    const mapped = items.map(item => {
      if (!object(item) || !object(item.attributes)) return item;
      const attributes = { ...item.attributes };
      for (const [key, field] of Object.entries(attributes)) {
        if (!object(field) || field.type !== 'text/markdown') continue;
        if (typeof field.value !== 'string') throw new Error(`Markdown attribute '${key}' value must be a string`);
        if (field.value.length > 100_000) throw new Error(`Markdown attribute '${key}' exceeds 100000 characters`);
        total += field.value.length;
        // Conversion is synchronous; a bulk body must not block the server for seconds.
        if (total > 500_000) throw new Error('Markdown in one request exceeds 500000 characters; split the request');
        attributes[key] = { ...field, type: 'text/html', value: markdown.render(field.value) };
        converted = true;
      }
      return { ...item, attributes };
    });
    return { ...value, data: Array.isArray(value.data) ? mapped : mapped[0] };
  };
  if (!object(body)) return { body, converted };
  if ('resource' in body) {
    let part = body.resource;
    if (typeof part === 'string') {
      let parsed: unknown;
      try { parsed = JSON.parse(part); } catch { /* Leave malformed metadata unchanged. */ }
      if (parsed !== undefined) {
        const mapped = resource(parsed);
        if (converted) part = JSON.stringify(mapped);
      }
    } else part = resource(part);
    return { body: { ...body, resource: part }, converted };
  }
  return { body: resource(body), converted };
}
