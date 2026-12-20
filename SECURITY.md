# Security

**Report a vulnerability privately**: on this repository's **Security** tab, choose **Report a
vulnerability**. Please don't open a public issue or pull request for one. Say which version (commit)
you run, how the server is reached (tailnet, reverse proxy, Cloudflare Tunnel) and how to reproduce it.

This is a hobby project: fixes land on `main`, with no older versions maintained and no promised
response time.

What the server protects, and what it knowingly doesn't (callers can learn each other's addresses,
`jellyfinAuth: false` trusts every name, there is no moderation), is in the README under
[Security](README.md#security). A way around something that section promises is a vulnerability.
