// packages/engine/src/mcp/tools/web-search.ts
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { ok, fail, type Issue } from './errors.js';
import type { WebSearch } from '../../web/provider.js';
import { WebError } from '../../web/errors.js';
import { fetchesKnownAddressesOnly, type KnownWebAddresses } from '../../web/known-addresses.js';

/**
 * Registered whenever the server is given a search chain, which server startup always builds
 * (#539: Exa when keyed, then the keyless backups). See registerAllTools.
 * The result addresses a restricted client gets are remembered in `known`, which is what
 * lets that client fetch them afterwards (src/web/known-addresses.ts).
 */
export function registerWebSearch(server: McpServer, search: WebSearch, known?: KnownWebAddresses): void {
  server.tool(
    'web-search',
    'Search the public web. Returns ranked results with title, url and snippet, plus `provider`, the search service that answered: Exa when the Engine has a key, otherwise (or when Exa fails) a keyless backup (SearXNG when configured, Bing, DuckDuckGo). `published` is given only when the provider supplies it. Use fetch-url to read a result in full.',
    {
      query: z.string().describe('Search query'),
      num_results: z.number().optional().describe('Max results (default 5, clamped to 1..10)'),
    },
    async ({ query, num_results }, extra) => {
      if (!query.trim()) return fail('INVALID_PARAMS', 'query must be a non-empty string');
      const numResults = Math.min(Math.max(num_results ?? 5, 1), 10);
      try {
        const { provider, results, passedOver } = await search.search(query, { numResults });
        const clientId = extra?.authInfo?.clientId;
        if (fetchesKnownAddressesOnly(clientId)) known?.remember(clientId, results.map((r) => r.url));
        const warnings: Issue[] = passedOver.length === 0 ? [] : [{
          code: 'WEB_SEARCH_FALLBACK',
          severity: 'warning',
          message: `Results from ${provider}. Passed over: ${passedOver.map((p) => `${p.provider} (${p.reason})`).join('; ')}.`,
          details: { passed_over: passedOver },
        }];
        return ok({ results, provider }, warnings);
      } catch (err) {
        if (err instanceof WebError) return fail(err.errorCode, err.message);
        return fail('INTERNAL_ERROR', err instanceof Error ? err.message : String(err));
      }
    },
  );
}
