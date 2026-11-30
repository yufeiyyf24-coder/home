const XiaojiaData = (() => {
  const storageKey = 'juanjuan-prototype-v2';
  const legacyDiaryKey = 'juanjuan-garden-prototype-v1';
  const version = 1;
  let storageSnapshot;

  function readJson(key) {
    const raw = localStorage.getItem(key);
    return raw === null ? null : JSON.parse(raw);
  }

  function isDiary(entry) {
    return entry && typeof entry.id === 'string' &&
      /^\d{4}-\d{2}-\d{2}$/.test(entry.date) && !isNaN(Date.parse(entry.date + 'T12:00:00')) &&
      ['me', 'ai'].includes(entry.author) && typeof entry.title === 'string' && typeof entry.body === 'string';
  }

  function load(diarySamples) {
    let saved = {};
    try {
      storageSnapshot = localStorage.getItem(storageKey);
      const parsed = JSON.parse(storageSnapshot);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) saved = parsed;
    } catch {}
    let diaries = saved.diaries;
    if (!Array.isArray(diaries) || !diaries.every(isDiary)) {
      try {
        const legacy = readJson(legacyDiaryKey);
        if (Array.isArray(legacy) && legacy.every(isDiary)) diaries = legacy;
      } catch {}
    }
    return {
      ...saved,
      dataVersion: version,
      diaries: Array.isArray(diaries) && diaries.every(isDiary) ? diaries : diarySamples.map(entry => ({ ...entry })),
      memories: Array.isArray(saved.memories)
        ? saved.memories.filter(memory => memory && typeof memory.id === 'string' && typeof memory.text === 'string')
          .map(memory => ({ ...memory, enabled: memory.enabled !== false }))
        : []
    };
  }

  function save(state) {
    if (localStorage.getItem(storageKey) !== storageSnapshot) return 'conflict';
    const serialized = JSON.stringify(state);
    localStorage.setItem(storageKey, serialized);
    storageSnapshot = serialized;
    return 'saved';
  }

  function readSavedChats() {
    return readJson(storageKey)?.chats || [];
  }

  function reset() {
    localStorage.removeItem(storageKey);
    localStorage.removeItem(legacyDiaryKey);
  }

  function messageSource(chatId, messageId) {
    return { kind: 'message', chatId, messageId };
  }

  function diarySource(diaryId) {
    return { kind: 'diary', diaryId };
  }

  function favoriteSource(favorite) {
    if (favorite.source) return favorite.source;
    if (favorite.key.startsWith('diary:')) return diarySource(favorite.key.slice(6));
    if (favorite.key.startsWith('chat:')) return messageSource(favorite.chatId, favorite.key.slice(5));
    return null;
  }

  function resolveSource(source, chats, diaries) {
    if (source?.kind === 'diary') {
      const diary = diaries.find(entry => entry.id === source.diaryId);
      return diary ? { kind: 'diary', diary } : null;
    }
    if (source?.kind === 'message') {
      // Older favorites may only have a message ID.
      const candidates = source.chatId ? chats.filter(chat => chat.id === source.chatId) : chats;
      for (const chat of candidates) {
        const message = chat.messages.find(item => item.id === source.messageId);
        if (message) return { kind: 'message', chat, message };
      }
    }
    return null;
  }

  function saveMemory(memories, { id, text, enabled, source }) {
    const updatedAt = new Date().toISOString();
    const existing = memories.find(memory => memory.id === id);
    if (existing) {
      Object.assign(existing, { text, enabled, updatedAt });
      return existing;
    }
    const memory = { id, text, enabled, source, createdAt: updatedAt, updatedAt };
    memories.unshift(memory);
    return memory;
  }

  function searchMemories(memories, query) {
    const needle = query.trim().toLowerCase();
    return needle ? memories.filter(memory => memory.text.toLowerCase().includes(needle)) : memories;
  }

  function terms(text) {
    const pieces = text.toLowerCase().match(/\p{Script=Han}+|[a-z0-9]{2,}/gu) || [];
    return [...new Set(pieces.flatMap(piece => {
      if (!/^\p{Script=Han}/u.test(piece) || piece.length === 1) return [piece];
      return Array.from({ length: piece.length - 1 }, (_, index) => piece.slice(index, index + 2));
    }))];
  }

  function rankByMatch(items, keywords, ignoreUnrelated) {
    return items.map(item => {
      const text = item.text.toLowerCase();
      return { item, score: keywords.filter(term => text.includes(term)).length };
    }).filter(match => !ignoreUnrelated || match.score > 0).sort((a, b) => b.score - a.score).map(match => match.item);
  }

  function buildChatContext({ state, chatId, messages, historyChats = [] }) {
    const conversation = messages.filter(message => !message.streaming && !message.queued && message.text)
      .slice(-16).map(message => ({ role: message.role === 'bot' ? 'assistant' : 'user', text: message.text }));
    const query = conversation.findLast(message => message.role === 'user')?.text || '';
    const keywords = terms(query).slice(0, 48);
    const memories = state.memoryEnabled
      ? rankByMatch(state.memories.filter(memory => memory.enabled !== false), keywords, false)
        .slice(0, 6).map(memory => ({ id: memory.id, text: memory.text }))
      : [];
    const history = state.memoryEnabled && state.useHistory && keywords.length
      ? rankByMatch(historyChats.filter(chat => chat.id !== chatId).flatMap(chat =>
        chat.messages.filter(message => !message.streaming && !message.queued && message.text).map(message => ({
          source: messageSource(chat.id, message.id), text: message.text
        }))
      ), keywords, true).slice(0, 4)
      : [];
    return { instructions: state.prompt || '', query, conversation, memories, history };
  }

  return {
    load, save, readSavedChats, reset, messageSource, diarySource, favoriteSource,
    resolveSource, saveMemory, searchMemories, buildChatContext
  };
})();
