import { DOMParser, XMLSerializer, type Document, type Element } from '@xmldom/xmldom';

const ELEMENT_NODE = 1;

export type ParsedXmlDocument = Document & { readonly documentElement: Element };

export function parseXmlStrict(xml: string): ParsedXmlDocument {
  let parseError: string | undefined;
  const parser = new DOMParser({
    onError: (_level, message) => {
      parseError ??= message;
      throw new Error(message);
    },
  });
  const normalizedXml = xml.replace(/^\uFEFF/, '');
  const doc = parser.parseFromString(normalizedXml, 'application/xml');
  if (parseError || !doc.documentElement) {
    throw new Error(parseError ?? 'Missing root XML element.');
  }
  return doc as ParsedXmlDocument;
}

export function serializeXml(doc: Document): string {
  return new XMLSerializer().serializeToString(doc);
}

export function getDirectChildElements(parent: Element, localName?: string): Element[] {
  const expected = localName?.toLowerCase();
  const children: Element[] = [];
  for (let node = parent.firstChild; node !== null; node = node.nextSibling) {
    if (node.nodeType !== ELEMENT_NODE) {
      continue;
    }
    const element = node as Element;
    if (!expected || element.tagName.toLowerCase() === expected) {
      children.push(element);
    }
  }
  return children;
}

export function findDirectChildElement(parent: Element, localName: string): Element | undefined {
  return getDirectChildElements(parent, localName)[0];
}

export function decodeXmlName(value: string): string {
  return value.replace(/_x([0-9a-f]{4})_/gi, (_, codePoint: string) =>
    String.fromCodePoint(Number.parseInt(codePoint, 16))
  );
}

export function encodeXmlName(value: string): string {
  let result = '';
  for (let index = 0; index < value.length; index++) {
    const character = value[index];
    const codePoint = value.charCodeAt(index);
    const isValid = index === 0 ? /[A-Za-z_]/.test(character) : /[A-Za-z0-9_.-]/.test(character);
    if (character === '_' && /^x[0-9a-f]{4}_/i.test(value.slice(index + 1, index + 7))) {
      result += '_x005f_';
    } else if (isValid) {
      result += character;
    } else {
      result += `_x${codePoint.toString(16).padStart(4, '0')}_`;
    }
  }
  return result || '_';
}

export function normalizeSourceName(value: string): string {
  return decodeXmlName(value).toLowerCase();
}
