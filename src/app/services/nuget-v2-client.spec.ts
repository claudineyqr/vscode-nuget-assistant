import { firstValueFrom, of, throwError } from 'rxjs';
import { PackageSource } from '../../shared/models/package-source';
import { NuGetDataParsingError } from '../../shared/utils/nuget-data-parsing-error';
import { mapV2JsonEntry, NuGetV2Client } from './nuget-v2-client';
import { VersionService } from './version.service';

describe('NuGetV2Client', () => {
  const source: PackageSource = {
    name: 'V2 Feed',
    url: 'https://packages.example.test/api/v2',
    authorizationHeader: undefined,
  };

  const makeClient = (responder: (url: string, headers?: Record<string, string>) => string) => {
    const log = jest.fn();
    const client = new NuGetV2Client(
      new VersionService(),
      (url, _op, _src, headers) => of(responder(url, headers)),
      {
        log,
        createParsingError: (message) => new NuGetDataParsingError(message),
      }
    );
    return { client, log };
  };

  it('paginates OData JSON search responses, deduplicates versions, and filters prereleases', async () => {
    const { client } = makeClient((url, headers) => {
      expect(headers?.['Accept']).toContain('application/atom+xml');
      if (url.includes('page=2')) {
        return JSON.stringify({
          d: {
            results: [
              { Id: 'Contoso.Lib', Version: '2.0.0', Description: 'Latest' },
              { Id: 'Contoso.Lib', Version: '3.0.0-beta.1', Description: 'Pre' },
            ],
          },
        });
      }
      return JSON.stringify({
        d: {
          results: [{ Id: 'Contoso.Lib', Version: '1.0.0', Description: 'Old' }],
          __next: 'https://packages.example.test/api/v2/Search()?page=2',
        },
      });
    });

    const rows = await firstValueFrom(client.search("O'Reilly", false, source, `${source.url}/Packages`));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: 'Contoso.Lib', version: '2.0.0', sourceName: 'V2 Feed' });
  });

  it('parses Atom XML entries in FindPackagesById and preserves required prerelease versions', async () => {
    const { client } = makeClient(() => `
      <feed xmlns="http://www.w3.org/2005/Atom" xmlns:m="http://schemas.microsoft.com/ado/2007/08/dataservices/metadata" xmlns:d="http://schemas.microsoft.com/ado/2007/08/dataservices">
        <entry>
          <published>2025-01-01T00:00:00Z</published>
          <m:properties>
            <d:Id>Contoso.Lib</d:Id>
            <d:Version>1.0.0</d:Version>
            <d:Description>Stable</d:Description>
          </m:properties>
        </entry>
        <entry>
          <published>2025-02-01T00:00:00Z</published>
          <m:properties>
            <d:Id>Contoso.Lib</d:Id>
            <d:Version>2.0.0-rc.1</d:Version>
            <d:Description>RC</d:Description>
          </m:properties>
        </entry>
      </feed>
    `);

    const rows = await firstValueFrom(
      client.searchByPackageIds(['Contoso.Lib'], '', false, source, source.url, { 'contoso.lib': '2.0.0-rc.1' })
    );
    expect(rows[0].versions?.map((v) => v.version)).toEqual(['2.0.0-rc.1', '1.0.0']);
  });

  it('classifies malformed XML/JSON as NuGetDataParsingError and handles lookup failures gracefully', async () => {
    const { client: badJsonClient } = makeClient(() => '{ invalid json');
    await expect(firstValueFrom(badJsonClient.search('', false, source, source.url))).rejects.toBeInstanceOf(NuGetDataParsingError);

    const { client: badXmlClient } = makeClient(() => '<feed><entry></feed>');
    await expect(firstValueFrom(badXmlClient.search('', false, source, source.url))).rejects.toBeInstanceOf(NuGetDataParsingError);

    const log = jest.fn();
    const failingClient = new NuGetV2Client(
      new VersionService(),
      () => throwError(() => new Error('network down')),
      { log, createParsingError: (message) => new NuGetDataParsingError(message) }
    );
    const rows = await firstValueFrom(failingClient.searchByPackageIds(['Contoso.Lib'], '', false, source, source.url));
    expect(rows).toEqual([]);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('network down'), 'error');
    expect(mapV2JsonEntry({ Id: '', Version: '1.0.0' })).toBeNull();
  });

  it('stops paginating when OData JSON __next or Atom rel="next" cycles back to a visited URL', async () => {
    const jsonRequestedUrls: string[] = [];
    const { client: jsonClient } = makeClient((url) => {
      jsonRequestedUrls.push(url);
      if (url.includes('page=2')) {
        return JSON.stringify({
          d: {
            results: [{ Id: 'Contoso.Lib', Version: '2.0.0', Description: 'Page 2' }],
            __next: jsonRequestedUrls[0],
          },
        });
      }
      return JSON.stringify({
        d: {
          results: [{ Id: 'Contoso.Lib', Version: '1.0.0', Description: 'Page 1' }],
          __next: 'https://packages.example.test/api/v2/Search()?page=2',
        },
      });
    });

    const jsonRows = await firstValueFrom(jsonClient.search('Contoso', false, source, source.url));
    expect(jsonRequestedUrls).toHaveLength(2);
    expect(jsonRows.map((row) => [row.id, row.version])).toEqual([['Contoso.Lib', '2.0.0']]);

    const atomRequestedUrls: string[] = [];
    const { client: atomClient } = makeClient((url) => {
      atomRequestedUrls.push(url);
      const isSecondPage = url.includes('page=2');
      const nextHref = (isSecondPage ? atomRequestedUrls[0] : 'https://packages.example.test/api/v2/FindPackagesById()?page=2')
        .replace(/&/g, '&amp;');
      const version = isSecondPage ? '2.0.0' : '1.0.0';
      return `
        <feed xmlns="http://www.w3.org/2005/Atom" xmlns:m="http://schemas.microsoft.com/ado/2007/08/dataservices/metadata" xmlns:d="http://schemas.microsoft.com/ado/2007/08/dataservices">
          <link rel="next" href="${nextHref}" />
          <entry>
            <published>2025-01-01T00:00:00Z</published>
            <m:properties>
              <d:Id>Contoso.Lib</d:Id>
              <d:Version>${version}</d:Version>
              <d:Description>Atom</d:Description>
            </m:properties>
          </entry>
        </feed>
      `;
    });

    const atomRows = await firstValueFrom(atomClient.searchByPackageIds(['Contoso.Lib'], '', false, source, source.url));
    expect(atomRequestedUrls).toHaveLength(2);
    expect(atomRows[0].versions?.map((version) => version.version)).toEqual(['2.0.0', '1.0.0']);
  });
});
