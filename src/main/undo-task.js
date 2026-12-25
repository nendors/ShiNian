function undoableItems(history, taskId) {
  return history
    .map((item, index) => ({ item, index }))
    .filter(({ item }) => item.taskId === taskId && item.undoFingerprint && !item.undoneAt
      && !item.replacedAt && !item.error && !item.skipped);
}

// Undoes every undoable record of one task. Each record is verified independently by `undoItem`;
// a failure leaves that record untouched and the remaining ones still proceed.
async function undoTask(history, taskId, undoItem) {
  const targets = undoableItems(history, taskId);
  const failed = [];
  let undone = 0;
  for (const { item, index } of targets) {
    try {
      history[index] = await undoItem(item);
      undone++;
    } catch (error) {
      failed.push({ id: item.id, source: item.source, message: error.message });
    }
  }
  return { total: targets.length, undone, failed };
}

module.exports = { undoTask, undoableItems };
