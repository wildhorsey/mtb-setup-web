# Website

The public files of the app, served by GitHub Pages from `main`, folder `/`.

| Address | File |
|---|---|
| `https://wildhorsey.github.io/mtb-setup-web/privacy/` | `privacy/index.md` |
| `https://wildhorsey.github.io/mtb-setup-web/app/versions.json` | `app/versions.json` |

**Everything pushed here is public at once**, also on a branch or in a pull request.

The name of the app is set in `_config.yml` and nowhere else. In pages it is written `{{ site.title }}`.

## Change the version file

`app/versions.json` can block the app for every rider. Every change goes through a pull request that the owner approves.

```json
{
  "schema": 1,
  "android": {"minimum": "1.0.0", "recommended": "1.2.0", "message": "Fixes a problem with saving runs."},
  "ios": {}
}
```

- `minimum`: older versions must update before they can be used.
- `recommended`: older versions are asked to update.
- A version is one to three numbers separated by dots. `1.2` equals `1.2.0`.
- A missing or empty value means there is no limit.
- `message` is plain text of at most 200 characters. Empty means the standard text.
- Before you set `minimum`, check that this version is available in the store.

Released apps read this file for years, so fields are only ever added, together with the check.

**To undo a change:** revert its pull request (the Revert button), get the check to pass and merge. To remove all limits, set `"android"` and `"ios"` to `{}`. A change takes about 10 minutes to reach riders because of caching.

## The test page

For now `privacy/index.md` is a test page, not the privacy policy. It tests the address, and search engines are asked not to index it. The check accepts it only as it is: the fixed header and notice, then lorem ipsum.

**Keep the fixed header and notice exactly as they are.** The check reads the whole history, and an older version of the page with other wording would count as a policy, after which the test page is refused.

When the real policy replaces the page, replace the whole of `privacy/index.md`. Nothing else has to change: the policy has no `test_page` line and no lorem ipsum, so every rule applies to it, and it has no `noindex`. Once a policy is in the history, the test page is refused.

The exception can be removed afterwards: the test page rules in `tools/check-site.mjs` and their tests, the `page.test_page` line in `_layouts/default.html` and this section.

## Checks

```
node --test tools/check-site.test.mjs
node tools/check-site.mjs
node tools/check-site.mjs --draft
```

The job `site-check` runs the tests, the strict check and two builds of the site. It refuses:

- a version file that is not readable JSON, is over 10 KB, has a `schema` other than 1, a platform that is not an object, a wrong version, a wrong or too long message, or an unknown or repeated field
- a `recommended` version below `minimum`
- the name of the app anywhere except `_config.yml`
- an open placeholder `[OWNER n: ...]` in a published file, also with small typing errors, and `TODO` notes
- a policy without its main heading and real text
- a policy that was removed after it was added
- filler text or `test_page` in any published file other than the exact test page. Filler words that are also English, such as `in` or `non`, are not counted
- the test page in place of a policy that is anywhere in the history. A shallow copy of the repository is refused when the history is needed

The check prints the limits that the version file sets. Read them before you approve a change.

`--draft` lists the open placeholders without failing on them, for work in progress. Nothing is ready to publish until the strict form passes.

The check does not stop a direct push, and GitHub Pages publishes whatever is on `main`. The protection comes from the two rules on `main`:

1. For everyone, without bypass: a pull request, `site-check` passing and up to date, no force push, no deletion.
2. One approval by a code owner. Administrators may bypass this rule for pull requests only.
