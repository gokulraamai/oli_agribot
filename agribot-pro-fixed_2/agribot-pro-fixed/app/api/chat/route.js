export async function POST(req) {
  try {
    const { messages, system } = await req.json();

    const body = {
      model: "llama-3.3-70b-versatile",
      max_tokens: 2048,
      temperature: 0.7,
      stream: true,
      messages: [
        ...(system ? [{ role: "system", content: system }] : []),
        ...messages,
      ],
    };

    const groqRes = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${process.env.GROQ_API_KEY}`,
      },
      body: JSON.stringify(body),
    });

    if (!groqRes.ok) {
      const err = await groqRes.json().catch(() => ({}));
      return Response.json(
        { error: err.error?.message || "Groq API error" },
        { status: groqRes.status }
      );
    }

    // Transform Groq SSE (OpenAI format) → Anthropic-compatible SSE
    // so the frontend needs zero changes
    const encoder = new TextEncoder();

    const transformed = new ReadableStream({
      async start(controller) {
        const reader = groqRes.body.getReader();
        const decoder = new TextDecoder();

        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;

            const chunk = decoder.decode(value, { stream: true });
            for (const line of chunk.split("\n")) {
              if (!line.startsWith("data: ")) continue;
              const raw = line.slice(6).trim();
              if (!raw || raw === "[DONE]") continue;

              try {
                const evt = JSON.parse(raw);
                const text = evt.choices?.[0]?.delta?.content || "";
                if (!text) continue;

                // Emit in Anthropic content_block_delta format
                const out = JSON.stringify({
                  type: "content_block_delta",
                  delta: { type: "text_delta", text },
                });
                controller.enqueue(encoder.encode(`data: ${out}\n\n`));
              } catch {
                // skip malformed chunks
              }
            }
          }
        } finally {
          controller.close();
        }
      },
    });

    return new Response(transformed, {
      headers: {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
      },
    });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
}
