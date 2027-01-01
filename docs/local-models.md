# Local models

A chat can run on a model on your own machine. This guide uses opencode for it: duckdock shows the models that opencode
finds.

You need opencode v2 on the chat's host, and one model server: Ollama, LM Studio or vLLM.

## What the machine must do

- Give the model a context of at least 64,000 tokens. opencode's instructions and tools take about 15,000 tokens before your
  first word.
- Use a GPU, or a Mac with a lot of memory. The model and its context must fit in the memory of the GPU.
- Pick a model that can call tools. Without tools the agent cannot read or edit files.

On a Mac with an M1 and 16 GB, a 4B model did not finish one small edit in 170 seconds. On a server without a GPU, a
2B model wrote about one token a second. Such a machine is not enough for an agent.

## The model server on the chat's host

1. Start the server with a large context. For Ollama:

   ```bash
   OLLAMA_CONTEXT_LENGTH=64000 ollama serve
   ```

   If the Ollama app runs the server, set the context length in the app's settings. If systemd runs it, run
   `systemctl edit ollama.service`, and add `Environment="OLLAMA_CONTEXT_LENGTH=64000"` under `[Service]`. Then restart
   the service.

2. Download a model that can call tools: `ollama pull <model>`.
3. In duckdock, start an opencode chat and pick the model. opencode finds a server at its usual address by itself:

   | Server    | Address                    |
   | --------- | -------------------------- |
   | Ollama    | `http://127.0.0.1:11434`   |
   | LM Studio | `http://127.0.0.1:1234/v1` |
   | vLLM      | `http://127.0.0.1:8000/v1` |

4. While the chat answers, run `ollama ps`. `CONTEXT` must show the size that you set. `PROCESSOR` must show `100% GPU`.

opencode does not know whether a vLLM model can call tools, so it starts such a model without them.

## The model server on another machine

Write its address in `~/.config/opencode/opencode.json` on the chat's host:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "providers": {
    "ollama": { "settings": { "baseURL": "http://gpu-host:11434/v1" } }
  }
}
```

For the other servers, use `lmstudio` or `vllm` in place of `ollama`.

**Caution:** Ollama does not ask for a password. Anyone who reaches its port can use it. Do not open the port to the
internet. Use a private network, such as Tailscale, or an SSH tunnel from the chat's host:

```bash
ssh -N -L 11434:127.0.0.1:11434 gpu-host
```

With the tunnel, the model is at the usual address, and opencode needs no setting.

## Settings that help

Merge these into the same file:

```json
{
  "agents": { "title": { "disabled": true } },
  "providers": {
    "ollama": {
      "models": { "<model>": { "limit": { "context": 64000, "output": 8192 } } }
    }
  }
}
```

- **`title`:** opencode asks the model for a title while the first turn runs. A server that takes one request at a time
  can make the turn wait for it. This setting stops that request.
- **`limit`:** opencode takes the largest context of the model, not the one that Ollama gives it. Set the same number as on the
  server. The context meter is then right, and opencode compacts the chat in time.

## If something is wrong

- **The model is not in the menu.** Check that the server runs. duckdock keeps the list for 10 minutes, so a new model can
  come later. A server that takes more than about a
  third of a second for an answer can be missing.
- **"Model unavailable".** opencode did not get the model from the server within 5 seconds.
- **The answer does not come.** See `ollama ps`. If a part of the model is on the CPU, take a smaller model.
- **The agent forgets its task.** The context on the server is too small.

## What still leaves the machine

A local model answers the chat. Other parts still use the network:

- If Codex works on the host, duckdock asks it for a title of a new chat. Codex gets the start of your first message.
- Trackers, pull requests, the other agents and the web tools work as before.
