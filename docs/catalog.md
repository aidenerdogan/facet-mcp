# Twenty ready-to-preview GET tools

Review [untrusted selected text](review.md#untrusted-selected-text) before passing API results to an agent with other tools.

The [catalog directory](../examples/catalog/) contains five standalone bundles. Serve one bundle to expose four tools, or load the directory to expose all twenty. The loader combines top-level JSON files in filename order. It skips the nested [fixture directory](../examples/catalog/fixtures/).

## Try one without contacting a provider

From a directory with the package installed, run the commands below. In a source checkout, use `catalog=examples/catalog` and `node dist/main.js` after building.

```sh
catalog=node_modules/@aidenerdogan/facetsieve/examples/catalog
npx --no-install facetsieve validate "$catalog"
npx --no-install facetsieve preview "$catalog" github_runs '{"owner":"cli","repo":"cli","count":3}' "$catalog/fixtures/github_runs.json"
```

The fixture includes a commit message. The entire preview result is

```json
[{"conclusion":null,"run":12345678901,"status":"in_progress","url":"https://example.org/runs/12345678901"}]
```

To try any other tool, replace the name, JSON arguments and fixture filename using the matching row below. Every fixture is synthetic. A fixture illustrates a response shape and need not describe the real object named by the sample arguments.

To expose only package lookups through an MCP host, use `facetsieve serve /absolute/path/to/catalog/packages.json`. A real tool call sends the supplied arguments to the named provider. Review each policy before serving it. Keep private search terms, tokens and internal identifiers out of requests. These examples use public endpoints without credentials.

## [Package discovery](../examples/catalog/packages.json)

| Tool | Example arguments | Returned information |
| --- | --- | --- |
| `pypi_release` | `{"project":"httpx","version":"0.28.1"}` | [PyPI](https://docs.pypi.org/api/json/) release identity, Python requirement and yanked flag |
| `npm_latest` | `{"package":"typescript"}` | [npm registry](https://github.com/npm/registry/blob/main/docs/REGISTRY-API.md) name, latest version and tarball URL. No package download |
| `npm_downloads` | `{"package":"express"}` | [npm download statistics](https://github.com/npm/registry/blob/main/docs/download-counts.md) for the previous week and exact dates |
| `npm_search` | `{"terms":"markdown parser","count":3}` | [npm search](https://github.com/npm/registry/blob/main/docs/REGISTRY-API.md) names, versions and package links |

## [Places, calendars and weather](../examples/catalog/places.json)

| Tool | Example arguments | Returned information |
| --- | --- | --- |
| `place_search` | `{"name":"Berlin","count":3}` | [Open-Meteo geocoding](https://open-meteo.com/en/docs/geocoding-api) location IDs, names, country codes and time zones |
| `postal_places` | `{"country":"us","postal":"90210"}` | [Zippopotam.us](https://www.zippopotam.us/) place and state names and abbreviations. Use a string to preserve leading zeros |
| `holiday_calendar` | `{"country":"AT","year":2026}` | [Nager Holidays](https://nagerholidays.com/api) dates, English names and national flags. Regional entries may appear |
| `berlin_conditions` | `{}` | [Open-Meteo](https://open-meteo.com/en/docs) model time in UTC, integer weather code and daylight flag for fixed Berlin coordinates |

## [Project activity and service status](../examples/catalog/projects.json)

| Tool | Example arguments | Returned information |
| --- | --- | --- |
| `gitlab_project` | `{"id":278964}` | [GitLab project](https://docs.gitlab.com/api/projects/) namespace, visibility and last activity |
| `gitlab_issues` | `{"id":278964,"count":3}` | [GitLab issues](https://docs.gitlab.com/api/issues/) with issue numbers, titles, states and links |
| `github_status` | `{}` | [GitHub Status](https://www.githubstatus.com/api) overall indicator, message and page update time |
| `cloudflare_incidents` | `{}` | [Cloudflare Status](https://www.cloudflarestatus.com/api) unresolved incident names, statuses, impact and short links. An empty list is valid |

## [Library and cultural reference](../examples/catalog/reference.json)

| Tool | Example arguments | Returned information |
| --- | --- | --- |
| `book_search` | `{"terms":"pride and prejudice","count":3}` | [Open Library](https://openlibrary.org/dev/docs/api/search) work keys, titles and edition counts |
| `journal_info` | `{"issn":"0028-0836"}` | [Crossref](https://www.crossref.org/documentation/retrieve-metadata/rest-api/) journal title, publisher and registered DOI count |
| `artwork_info` | `{"id":27992}` | [Art Institute of Chicago](https://api.artic.edu/docs/) title, artist, date and the collection’s public domain flag |
| `tv_show` | `{"id":82}` | [TVmaze](https://www.tvmaze.com/api) title, status, premiere date and source URL. Retain attribution when displaying results |

## [GitHub repository activity](../examples/catalog/repositories.json)

| Tool | Example arguments | Returned information |
| --- | --- | --- |
| `github_repo` | `{"owner":"nodejs","repo":"node"}` | [Repository](https://docs.github.com/en/rest/repos/repos) default branch, archive flag, star and fork counts |
| `github_release` | `{"owner":"cli","repo":"cli"}` | [Latest release](https://docs.github.com/en/rest/releases/releases) tag, publication time and page URL |
| `github_pulls` | `{"owner":"github","repo":"docs","count":3,"page":1}` | [Open pull requests](https://docs.github.com/en/rest/pulls/pulls) with numbers, titles and links |
| `github_runs` | `{"owner":"cli","repo":"cli","count":3}` | [Workflow runs](https://docs.github.com/en/rest/actions/workflow-runs) with IDs, status, nullable conclusion and link |

## Limits and verification

All `count` arguments accept 1–10. The two GitHub list tools and `gitlab_issues` accept an optional `page` from 1 to 100. Results must fit both the declared item cap and the UTF-8 budget. A missing field, wrong type, extra row beyond the cap or oversized result rejects the entire view. Some providers omit a results array for an empty search, which produces `VIEW_MISMATCH`.

The [sample inputs](../examples/catalog/fixtures/inputs.json) also drive the deterministic tests and optional checks. From a built source checkout run

```sh
node --test test/catalog.test.mjs
FACETSIEVE_LIVE_ACCEPT=1 node acceptance/catalog.mjs
```

The first command uses local fixtures. It checks request construction, exact returned fields, omission of extra data, invalid input and changed field types for every tool. The second command contacts public services sequentially, once per tool. It uses the built HTTP executor directly and bypasses MCP client negotiation. It reports only names, row counts, aggregate totals and fixed errors. A zero-row success checks the list envelope alone. Any failed check exits nonzero.

Live checks are point-in-time observations. Rate limits, service availability, endpoint changes, redirects and body sizes affect results. Review each provider’s current terms, attribution requirements and request limits before deployment. The bundled policies illustrate the FacetSieve contract and do not establish provider endorsement or ongoing availability.
