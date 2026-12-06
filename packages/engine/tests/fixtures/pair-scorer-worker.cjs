// A stand-in worker for the #775 score-pairs request: scores a pair by its texts' lengths, and
// fails a pair whose first text is "fail".
process.send?.({ type: 'ready' });

process.on('message', (message) => {
  if (message.type === 'shutdown') process.exit(0);
  if (message.type === 'embed') {
    process.send?.({ type: 'embed-result', requestId: message.requestId, vectors: [Array(256).fill(0.5)] });
    return;
  }
  if (message.type !== 'score-pairs') return;
  if (message.pairs.some(([a]) => a === 'fail')) {
    process.send?.({ type: 'embed-error', requestId: message.requestId, error: 'scorer failed' });
    return;
  }
  process.send?.({ type: 'score-pairs-result', requestId: message.requestId, scores: message.pairs.map(([a, b]) => a.length + b.length) });
});
