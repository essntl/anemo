import type { Messages } from '@/lib/i18n'

const messages: Messages = {
  "{phase} paused at {time}": "{phase}: пауза на {time}",
  "Playing: {title}": "Играет: {title}",
  "Paused: {title}": "На паузе: {title}",
  "{title}. Open": "{title}. Открыть",
  "{title}. Dismiss": "{title}. Закрыть",
  "{summary}. Show controls": "{summary}. Показать управление",
  "Break": "Перерыв",
  "Focus and music controls": "Управление фокусом и музыкой",
  "Add a minute": "Добавить минуту",
  "Skip to the next phase": "Перейти к следующей фазе",
  "Pause timer": "Приостановить таймер",
  "Start timer": "Запустить таймер",
  "Previous track": "Предыдущий трек",
  "Pause music": "Приостановить музыку",
  "Play music": "Воспроизвести музыку",
  "Next track": "Следующий трек",
  "Open Focus": "Открыть «Фокус»",
  "Open Music": "Открыть «Музыку»",
  "{n} thing happened while you focused | {n} things happened while you focused": "{n} событие за время фокусировки | {n} события за время фокусировки | {n} событий за время фокусировки",
  "Plugin activity": "Активность плагина",
  "Plugins in the Island": "Плагины в Островке",
  "Plugins can show a short status in the Dynamic Island and flash a brief alert, never with a sound and at most once a minute. A running timer or music comes first.": "Плагины могут показывать короткое состояние в Островке и ненадолго привлекать внимание, без звука и не чаще раза в минуту. Работающий таймер или музыка важнее.",
  "No plugin you have switched on shows anything in the Island.": "Ни один включённый плагин ничего не показывает в Островке.",
}
export default messages
