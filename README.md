# LeetCode Tracker

A Chrome extension that commits your accepted LeetCode solutions to a GitHub repository, automatically.

[![CI](https://github.com/JeffreyGbeho/leetcode-tracker/actions/workflows/ci.yml/badge.svg)](https://github.com/JeffreyGbeho/leetcode-tracker/actions/workflows/ci.yml)
[![Chrome Web Store version](https://img.shields.io/chrome-web-store/v/mojbjmadgddjbhokmpgnceiplpdkaodj)](https://chromewebstore.google.com/detail/leetcode-tracker/mojbjmadgddjbhokmpgnceiplpdkaodj)
[![Chrome Web Store rating](https://img.shields.io/chrome-web-store/rating/mojbjmadgddjbhokmpgnceiplpdkaodj)](https://chromewebstore.google.com/detail/leetcode-tracker/mojbjmadgddjbhokmpgnceiplpdkaodj)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

**[Install from the Chrome Web Store](https://chromewebstore.google.com/detail/leetcode-tracker/mojbjmadgddjbhokmpgnceiplpdkaodj)**

## What it does

Solve a problem on LeetCode, get it accepted, and the extension pushes the solution to the repository you picked. Nothing to copy, nothing to commit by hand.

Each problem gets its own folder, with the solution and the problem statement converted to Markdown:

```
leetcode-solutions/
├── 1-TwoSum/
│   ├── 1-TwoSum.java
│   └── README.md
├── 11-ContainerWithMostWater/
│   ├── 11-ContainerWithMostWater.java
│   └── README.md
└── …
```

## Why I built it

Several extensions already synced LeetCode with GitHub, but none of them kept up when LeetCode shipped its new interface. I wanted one that worked, so I wrote it, and I have maintained it since 2023.

## Features

- **Automatic sync** on every accepted submission, with a toast telling you whether the push succeeded.
- **Bulk sync** of the problems you solved before installing the extension.
- **Problem statement as README**, generated next to each solution.
- **Optional subfolder**, to keep solutions inside an existing repository.
- **Submit only new solutions**, to skip a commit when the code has not changed.
- **Multiple submissions per problem**, to keep several approaches side by side.
- **Comments on submissions**, to attach a note to a solution when you submit it.
- **Solved counter** by difficulty (easy, medium, hard) in the popup.

Supported languages: C, C++, C#, Dart, Elixir, Erlang, Go, Java, JavaScript, Kotlin, MySQL, PHP, PostgreSQL, Python, Racket, Ruby, Rust, Scala, Swift, TypeScript.

## Getting started

1. Install the extension and open it.
2. Click **Authenticate** to link your GitHub account.
3. Enter the repository that will receive your solutions (and a subfolder, if you want one).
4. Solve problems. Open the popup at any time to see your progress.

## How it works

LeetCode is a single-page app, so the extension watches route changes rather than page loads, then reads the problem and the submission result once LeetCode reports it as accepted. Files are created and updated through the GitHub REST API.

Bulk sync runs in the Manifest V3 service worker, where there is no DOM. The HTML-to-Markdown conversion of problem statements is therefore purely string based.

| Path | Role |
|---|---|
| `scripts/leetcode.js` | Entry point injected into LeetCode pages |
| `scripts/services/route-service.js` | Detects SPA navigations |
| `scripts/services/leetcode-service.js` | Reads problem and submission data |
| `scripts/services/github-service.js` | Creates and updates files through the GitHub API |
| `scripts/services/sync-service.js` | Bulk sync of previously solved problems |
| `scripts/utils/readme-utils.js` | Problem statement to Markdown |
| `background.js` | Service worker |
| `popup.html`, `popup.js` | Extension popup and settings |

## Development

The extension has no build step and no runtime dependencies.

1. Fork and clone the repository.
2. [Create a GitHub OAuth app](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/creating-an-oauth-app) with `https://github.com/` as the callback URL.
3. Create `environment.js` at the root of the project (it is git-ignored) with your app's credentials:

   ```js
   export const ENV = {
     URL: "https://github.com/login/oauth/authorize",
     ACCESS_TOKEN_URL: "https://github.com/login/oauth/access_token",
     REDIRECT_URL: "https://github.com/",
     REPOSITORY_URL: "https://api.github.com/repos/",
     USER_INFO_URL: "https://api.github.com/user",
     CLIENT_SECRET: "YOUR_CLIENT_SECRET_KEY",
     CLIENT_ID: "YOUR_CLIENT_ID",
     SCOPES: ["repo"],
     HEADER: {
       Accept: "application/json",
       "Content-Type": "application/json",
     },
   };
   ```

4. Open `chrome://extensions`, enable **Developer mode**, click **Load unpacked** and select the project folder.

Run the tests with Node 20 or later:

```sh
npm test
```

## Contributing

Bug reports and pull requests are welcome. For a bug, the LeetCode problem URL and the language you submitted in are usually enough to reproduce it. For a change in behavior, open an issue first so we can agree on the approach.

Pull request titles follow [Conventional Commits](https://www.conventionalcommits.org/) (`fix: ...`, `feat: ...`), because the next version number is computed from them. [CONTRIBUTING.md](CONTRIBUTING.md) explains the rule, how a pull request is merged, and how a release reaches the Chrome Web Store.

Thanks to everyone who has reported issues and sent patches: [contributors](https://github.com/JeffreyGbeho/leetcode-tracker/graphs/contributors).

## License

[MIT](LICENSE)
