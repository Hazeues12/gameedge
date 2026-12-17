# Deploy GameEdge on GitHub Pages

## What you are publishing

You are publishing a small online front door at:

`https://YOUR-USERNAME.github.io/gameedge/`

That page links to the live GameEdge app. The live app keeps the hourly feed, scoreboard, markets, prediction ledger, chats and settings.

## Steps

1. On GitHub, create a new repository named `gameedge`.
2. Unzip `gameedge-github-repo.zip` on your device.
3. Upload the contents of the unzipped folder to the repo. `index.html`, `config.js`, `README.md`, `docs` and `.github` should be at the top level. Do not upload only the zip file.
4. Open the live GameEdge app and use the Share control on the app page to copy its link.
5. In GitHub, open `config.js`, click edit, and paste the link like this:

```js
window.GAMEEDGE_APP_URL = "PASTE_GAMEEDGE_LINK_HERE";
```

6. Commit the change to `main`.
7. In the repo, open Settings, then Pages.
8. Under Build and deployment, set Source to GitHub Actions.
9. Open the Actions tab and watch the Deploy to GitHub Pages workflow finish.
10. Open `https://YOUR-USERNAME.github.io/gameedge/`.

## If something looks wrong

- Page says one setup step left: `config.js` still has an empty link, or the commit has not deployed yet.
- 404 page: Pages source may not be set to GitHub Actions yet, or the first deploy is still running.
- Workflow failed: open Actions, click the failed run, and read the first red step. The usual causes are Pages not enabled or files uploaded inside an extra folder.
- Button opens the wrong place: recheck the link in `config.js`.

## Private or public

A public repo is simplest for GitHub Pages. Do not put private data, passwords, API keys, tokens or account details in the repo. The live app link itself should be treated like an access link: anyone who has it may be able to open the app.
