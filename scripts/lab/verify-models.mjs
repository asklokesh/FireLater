import assert from 'node:assert/strict';

// The parent Docker rehearsal owns this disposable workspace, object storage and cleanup.
export async function verifyModelProtocols({ json, request, assigned, slug }) {
  for (const provider of ['openai', 'anthropic', 'openrouter']) {
    await json('/v1/assistant/settings', 'PUT', {
      provider,
      model: 'firelater-simulator',
      apiKey: 'firelater-local-simulation',
    });
    const chat = (prompt) =>
      json('/v1/assistant/chat', 'POST', { messages: [{ role: 'user', content: prompt }] });
    assert.ok((await chat('Show my work')).message.includes(assigned));
    const title = 'Integration ' + provider + ' ' + slug;
    const proposal = (await chat('Create an incident titled ' + title)).proposal;
    assert.equal(proposal.body.title, title);
    const search = '/v1/issues?search=' + encodeURIComponent(title);
    assert.equal((await json(search)).data.length, 0);
    const confirmation = '/v1/assistant/proposals/' + proposal.id + '/confirm';
    await json(confirmation, 'POST');
    assert.equal((await request(confirmation, { method: 'POST' })).status, 409);
    assert.equal((await json(search)).data[0].title, title);
    await json('/v1/assistant/settings/' + provider, 'DELETE');
  }

  console.log(
    'Verified model SDK read loops, confirmed writes, replay rejection and disconnect for OpenAI, Claude and OpenRouter.',
  );
}
