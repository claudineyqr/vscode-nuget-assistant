import {
  decodeXmlName,
  encodeXmlName,
  findDirectChildElement,
  getDirectChildElements,
  normalizeSourceName,
  parseXmlStrict,
  serializeXml,
} from './xml-utils';

describe('xml-utils', () => {
  it('parses valid XML and preserves comments and unrelated sections on round-trip', () => {
    const xml = `<?xml version="1.0" encoding="utf-8"?>
<configuration>
  <!-- keep this comment -->
  <config>
    <add key="globalPackagesFolder" value="packages" />
  </config>
  <packageSources>
    <add key="nuget.org" value="https://api.nuget.org/v3/index.json" />
  </packageSources>
</configuration>`;

    const doc = parseXmlStrict(xml);
    const packageSources = findDirectChildElement(doc.documentElement, 'packageSources');
    expect(packageSources).toBeDefined();
    expect(getDirectChildElements(packageSources!, 'add')).toHaveLength(1);

    const serialized = serializeXml(doc);
    expect(serialized).toContain('<!-- keep this comment -->');
    expect(serialized).toContain('<config>');
    expect(serialized).toContain('key="nuget.org"');
  });

  it('parses XML files that start with a UTF-8 BOM', () => {
    const xml = '\uFEFF<?xml version="1.0" encoding="utf-8"?>\n<configuration><packageSources /></configuration>\n';
    const doc = parseXmlStrict(xml);

    expect(doc.documentElement.tagName).toBe('configuration');
    expect(findDirectChildElement(doc.documentElement, 'packageSources')).toBeDefined();
  });

  it('throws on malformed XML', () => {
    expect(() => parseXmlStrict('<configuration><packageSources>')).toThrow();
    expect(() => parseXmlStrict('not xml')).toThrow();
  });

  it('encodes, decodes, and normalizes NuGet XML element names', () => {
    const encoded = encodeXmlName('My Feed 1.0');
    expect(encoded).toBe('My_x0020_Feed_x0020_1.0');
    expect(decodeXmlName(encoded)).toBe('My Feed 1.0');
    expect(normalizeSourceName(encoded)).toBe('my feed 1.0');
    expect(encodeXmlName('123Feed')).toBe('_x0031_23Feed');
    expect(encodeXmlName('_x0020_')).toBe('_x005f_x0020_');
  });
});
