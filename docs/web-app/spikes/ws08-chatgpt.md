# Spike: ChatGPT subscription on the web (WS8)

## Correction to the brief

The desktop app does not use the Codex CLI client or pi-ai's `openai-codex` provider. It uses OpenAI's official **Sign in with ChatGPT (SIWC)** plan sharing for open-source and local apps:

- `apps/desktop/electron/chatgpt.cjs`
- client `dynamic_agent_client`, with a per-user issued `oaiapp_…` client id
- provider id `chatgpt`
- loopback redirect `http://127.0.0.1:<port>/auth/callback`

## Options

| Option                                                             | Technical                                                                                        | Policy risk                                                                       |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------- |
| Codex CLI device code (`openai-codex`, `chatgpt.com/backend-api`)  | Works                                                                                            | **High**: impersonates OpenAI's first-party client. Do not ship.                  |
| SIWC "paste the redirected URL"                                    | Works: the pasted URL carries code, state and the issued client_id; the token endpoint is public | **Medium–high**: OpenAI routes "paid or remotely hosted" apps to an interest form |
| SIWC after OpenAI approval (interest form, ideally HTTPS redirect) | Clean                                                                                            | Low                                                                               |

## Sources

- https://developers.openai.com/siwc/token-sharing-open-source: "If you're interested in offering it in a paid or remotely hosted app, complete the interest form"
- https://openai.com/form/sign-in-with-chatgpt-interest/
- https://developers.openai.com/siwc/token-sharing-open-source/self-hosted-vms: refresh from a remote machine is expected
- https://openai.com/policies/terms-of-use/

## Required controls if the paste flow ships

- One `ext_agent_host_id` per user.
- Pending attempt stored server-side and bound to the session: state, nonce, verifier, fixed port, expires within 10 minutes, single use.
- The paste is a POST that requires a session and passes the CSRF check.
- Full ID token checks, as in `chatgpt.cjs:221-246`.
- Never log the pasted URL.
- Tokens encrypted with WS4.
- Refresh runs inside `CredentialStore.modify` under the user's lease; the rotated token is persisted before it is used.
- Disconnect calls the revocation endpoint.
