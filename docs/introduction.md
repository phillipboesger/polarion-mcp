# Introduction

Polarion MCP Server connects an AI assistant to Polarion.
It lets the assistant read and write Polarion through Polarion's REST API.

The server acts with the permissions of the Polarion user who connects.
Polarion still controls what that user can access and change.

## Is it for you?

- You work with Polarion projects, Work Items or Documents.
- You want to ask an AI assistant to find or update Polarion data.
- You have access to Polarion and can create a personal access token.
- You want to use an AI client that supports MCP.

## Which setup?

In the local setup, your AI app runs on your computer and starts the server.
This suits desktop apps, IDEs and command-line clients.

In the server setup, the server runs in Docker and clients connect to its URL.
This suits web apps such as claude.ai, ChatGPT and Le Chat, or a team sharing one server.

| Your situation | Setup | Chapter |
|---|---|---|
| Desktop app, IDE or CLI starts the server | Local setup | [Local setup](guides/local-npm.md) |
| Web app or shared team server | Server setup | [Server setup](guides/server-docker.md) |

Start with [prerequisites](guides/prerequisites.md), then use the [client guide](clients.md) for your app.

## How this guide is organized

- Part I: Getting started covers prerequisites, setup and clients.
- Part II: Using it explains the available features.
- Part III: Administration covers configuration, security and deployment.
- Part IV: Troubleshooting helps diagnose problems.
- Part V: For contributors explains the repository and development.

The [glossary](glossary.md) explains terms used throughout this guide.

<!-- book-nav:start -->
Next: [Glossary](glossary.md)
<!-- book-nav:end -->
