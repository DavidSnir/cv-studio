import { splitText } from '../format.js';

/** Sending to the one configured chat. Telegram refusing an edit or an answer never fails a flow. */
export function createChat({ bot, chatId, logger }) {
  const sendText = async (text, options = {}) => bot.api.sendMessage(chatId, text, options);
  const sendLong = async (text, options = {}) => {
    const chunks = splitText(text);
    const ids = [];
    for (const [index, chunk] of chunks.entries()) {
      const extra = index === chunks.length - 1 ? options : { ...options, reply_markup: undefined };
      ids.push(await sendText(chunk, extra));
    }
    return ids;
  };
  const answer = async (ctx, text, showAlert = false) => {
    try { await ctx.answerCallbackQuery({ text, show_alert: showAlert }); } catch {}
  };
  const edit = async (messageId, text, options = {}) => {
    try { await bot.api.editMessageText(chatId, messageId, text, options); } catch {}
  };
  const removeKeyboard = async (ctx) => {
    try { await ctx.editMessageReplyMarkup({ reply_markup: { inline_keyboard: [] } }); } catch {}
  };
  const replyError = async (error, prefix = '') => {
    const message = error?.status ? error.message : 'That operation failed. Check /status and try again.';
    await sendText(`${prefix}${prefix ? '\n' : ''}${message}`).catch(() => {});
    if (!error?.status) logger.error?.('Telegram bot operation failed.', error);
  };
  return { sendText, sendLong, answer, edit, removeKeyboard, replyError };
}
