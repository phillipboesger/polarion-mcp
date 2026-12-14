export interface MultipartPart {
  name: string;
  /** Set for parts that carry a filename. */
  file: boolean;
  content: Buffer;
}

const disposition = /^Content-Disposition: form-data; name="([^"]*)"(; filename="[^"]*")?$/;
const contentType = /^Content-Type: [\w.+/-]+$/;

/**
 * Strict reader for the multipart bodies this server builds. Anything it does not
 * fully understand returns undefined, so the caller can refuse the request.
 */
export function parseMultipart(body: Buffer, header: string): MultipartPart[] | undefined {
  const boundary = /^multipart\/form-data; boundary=([^\s;"]+)$/.exec(header)?.[1];
  if (!boundary) return undefined;
  const delimiter = `--${boundary}`;
  if (body.subarray(0, delimiter.length).toString() !== delimiter) return undefined;
  const parts: MultipartPart[] = [];
  let position = delimiter.length;
  for (;;) {
    const marker = body.subarray(position, position + 2).toString();
    if (marker === '--') return ['', '\r\n'].includes(body.subarray(position + 2).toString()) ? parts : undefined;
    const headerEnd = body.indexOf('\r\n\r\n', position + 2);
    if (marker !== '\r\n' || headerEnd < 0) return undefined;
    const [first, ...rest] = body.subarray(position + 2, headerEnd).toString().split('\r\n');
    const match = disposition.exec(first);
    const end = body.indexOf(`\r\n${delimiter}`, headerEnd + 4);
    if (!match || rest.length > 1 || !rest.every(line => contentType.test(line)) || end < 0) return undefined;
    parts.push({ name: match[1], file: match[2] !== undefined, content: body.subarray(headerEnd + 4, end) });
    position = end + 2 + delimiter.length;
  }
}
