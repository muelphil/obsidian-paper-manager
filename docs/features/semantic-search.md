# Semantic search

Search your papers by meaning, for example "methods that detect hallucinations without a reference
answer", instead of by keywords.

## Set up

Settings → AI models → **Semantic search**:

1. **Embedding model**: any OpenAI-compatible `/embeddings` model from your endpoints.
2. **Reranker** (optional): a `/rerank` model (Jina, Cohere-compatible, vLLM, Infinity, …) that re-orders
   the top 30 hits.
3. Click **Build index**.

Papers are embedded from title, authors, tags, abstract and summary. The index is stored in the plugin
folder (`embeddings.json`).

**Keep the index up to date** (off by default): re-embeds changed papers automatically, 30 seconds after an
edit. This is the only feature that contacts a service without you starting it, and only when you turn it
on.

## Where to use it

- The **paper table** search: click the icon in the search box, type a description, press Enter.
- The **collections panel** search.
- **MCP**: the `semantic_query` parameter of `search_papers`.
