# AI models

AI features use models you configure. Nothing is preset: no endpoint, no key, no model. Any
**OpenAI-compatible API** works, hosted or local.

## 1. Add an endpoint

Settings → AI models → **LLM endpoints** → *Add endpoint*.

- **Name**: shown in the model pickers.
- **Base URL**, including the version path:

| Provider | Base URL |
|---|---|
| OpenAI | `https://api.openai.com/v1` |
| OpenRouter | `https://openrouter.ai/api/v1` |
| Ollama (local) | `http://localhost:11434/v1` |
| LM Studio (local) | `http://localhost:1234/v1` |
| vLLM | `http://<host>:8000/v1` |

- **API key**: choose or create a secret. Keys are kept in Obsidian's secret storage, not in the plugin's
  settings file. Leave it empty for local servers without a key.
- **Models**: **Detect models** reads the endpoint's model list; the line shows how many are registered.
  You can also add a model id by hand.

You can add several endpoints, for example a local one and a hosted one.

## 2. Choose the models

Each model picker has two more choices next to it:

- **Reasoning**: model default, off, low, medium or high. Endpoints that do not support a reasoning setting
  ignore it; the plugin tries the common parameter names and remembers which one the server accepts.
- **At once**: how many requests run at the same time (1–8). Lower it if the endpoint answers with
  rate-limit or server errors.

| Picker | Used for | Defaults |
|---|---|---|
| **Model for other tasks** | finding papers in notes, tags, properties, adding and rewriting sections. Empty = the summarizer model | reasoning off (fastest), 3 at once (parts of a long note) |
| **Summarizer → Model** | paper summaries | model default, 2 papers at once |

Further summarizer settings: *Instructions*, *Status after summarizing*, *Paper text limit* (characters
of paper text sent; roughly four characters per token), *Temperature*.

## 3. Test

The **test** button (pulse icon) next to each model sends three tiny requests and shows whether and how
fast the model answered, whether it reasoned although asked not to, and the exact error otherwise (for
example a rejected key or an endpoint that never answers).

## Embeddings and reranking

Embedding and reranker models come from the same endpoints. See [Semantic search](../features/semantic-search.md).

## What is sent

Summaries use paper text. Tag and property suggestions use metadata and note content. Finding papers
uses the source note. Adding or rewriting sections uses your instruction, note context and available
PDF text. Requests go to the endpoint of the model you chose. See
[Network use and privacy](../reference/privacy.md).
