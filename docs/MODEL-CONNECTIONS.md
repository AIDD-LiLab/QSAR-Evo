# Model connections

No model is preselected: a new conversation asks you to select one. Open **Settings → Models & preferences → Configure research models**, add a connection, and enter the service's API base URL, API key and exact model ID. A display name is separate from the ID sent to the API; one connection can contain several models.

Choose the protocol implemented by the service: OpenAI Chat Completions (`openai-completions`), OpenAI Responses (`openai-responses`), or Anthropic Messages (`anthropic-messages`). Include any required URL prefix, such as `/v1`. Compatibility also depends on the service's conversation, streaming and tool-call behavior; protocol selection does not guarantee support for every vendor or model.

Chat Completions and Responses append `/chat/completions` and `/responses` to the base URL. The Anthropic adapter appends `/v1/messages`, so its base URL normally omits `/v1`. Model-list discovery supports the OpenAI format; enter Anthropic model IDs manually.

You can also start from the model picker at the bottom right of the chat input: **Add your own API & model…** (also at the bottom of the **Model** list) opens the same settings page, and it is available even when no model is configured. The picker lists the models of the connections you added and shows the one you selected.

After saving, select the connection and model in research chat's model picker. ORCHESTRATOR and dispatched specialists inherit the selected configuration. Adding a connection does not silently switch the current conversation, issue a test request or start research.

Recorder is required. With the API connection it retains separate API URL, authentication and model settings using a Chat Completions-compatible interface; with the OpenAI account chosen, signed in and enabled under Models & preferences it uses that account directly and needs none of them. Configure one of the two before research; there is no disable switch. Select API-key authentication or explicitly select no authentication for a compatible local service. It never borrows chat or login credentials. Evidence batches are automatically sent to its configured endpoint. Recording failures pause research until repaired; retry failed batches in Settings and confirm a new automatic run. Credentials remain in local application credential storage, separate from knowledge and research records.
