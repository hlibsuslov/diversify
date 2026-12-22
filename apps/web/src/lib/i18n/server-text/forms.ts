import type { ServerTextTable } from "./types";

/** What the shared schemas say about a value (packages/shared), zod's own words included: the same text comes from a form and from the API. */
export const FORMS: ServerTextTable = [
  // ---- the schemas' own messages
  ["Expected an integer amount in base units", "Сума має бути цілим числом", "The amount has to be a whole number"],
  ["Use at least 12 characters", "Щонайменше 12 символів"],
  ["Weights must add up to 100%", "Частки мають давати разом 100%", "The shares must add up to 100%"],
  ["Each token once", "Кожен токен можна додати лише раз", "Add each token only once"],
  ["The stablecoin share has no chain of its own", "Для частки стейблкоїнів мережу не вибирають", "The stablecoin share doesn't take a chain"],
  [
    "A token can be listed once, as an item or as one alternative",
    "Токен може бути в кошику лише раз: сам або як запасний",
    "A token can be in the basket once, on its own or as an alternative",
  ],
  ["Must be above 0", "Має бути більше нуля", "It has to be above zero"],
  ["The gas reserve must be above 0", "Запас на комісії має бути більшим за нуль", "The fee reserve has to be above zero"],
  ["Looks like not a bot token from @BotFather", "Це не схоже на токен бота від @BotFather", "This doesn't look like a bot token from @BotFather"],
  ["Telegram username, 5–32 letters, digits or _", "Ім’я в Telegram: 5–32 латинські літери, цифри або _", "A Telegram username: 5–32 letters, digits or _"],
  ["Give either chain and token, or underlying", "Виберіть токен або акцію", "Pick a token or a stock"],
  ["Give either query, or chain and token", "Введіть назву або виберіть токен", "Type a name or pick a token"],
  ["Expected a PNG, JPEG or WebP data URL", "Зображення має бути PNG, JPEG або WebP", "The picture must be a PNG, JPEG or WebP image"],
  [
    "Use https:// (http:// only for local hosts) and include {} where the value goes",
    "Адреса має починатися з https:// і містити {} там, де стоїть значення",
    "Start with https:// and put {} where the value goes",
  ],
  [
    "Use https:// (http:// only for local hosts) and include {address}; {chain} and {chainId} are optional",
    "Адреса має починатися з https:// і містити {address}",
    "Start with https:// and include {address}",
  ],
  [
    "Use https:// (http:// only for local hosts) and include {prompt}",
    "Адреса має починатися з https:// і містити {prompt}",
    "Start with https:// and include {prompt}",
  ],
  ["Use an https:// URL (http:// only for local hosts)", "Адреса має починатися з https://", "The address has to start with https://"],
  [
    "A custom assistant needs a template with {prompt}",
    "Для власного помічника потрібна адреса з {prompt}",
    "A custom assistant needs an address with {prompt}",
  ],

  // ---- a refused request: "body/items/0/weightBps <what is wrong>"
  ["body/{field} {why:say}", "{why} (поле {field})", "{why} (field {field})"],
  ["body {why:say}", "{why}"],
  ["querystring/{field} {why:say}", "{why} (поле {field})", "{why} (field {field})"],
  ["params/{field} {why:say}", "{why} (поле {field})", "{why} (field {field})"],

  // ---- zod's own messages (its English locale)
  ["Invalid input: expected {_}, received undefined", "Заповніть це поле", "Fill in this field"],
  ["Invalid input: expected {_}, received {_}", "Це значення не підходить", "This value does not fit"],
  ["Invalid input: expected {_}", "Це значення не підходить", "This value does not fit"],
  ["Invalid input", "Це значення не підходить", "This value does not fit"],
  ["Invalid option: expected one of {_}", "Виберіть один із варіантів", "Pick one of the options"],
  ["Too small: expected string to have >={n:num} character{_}", "Щонайменше {n} {n|символ|символи|символів}", "At least {n} {n|character|characters}"],
  ["Too big: expected string to have <={n:num} character{_}", "Щонайбільше {n} {n|символ|символи|символів}", "At most {n} {n|character|characters}"],
  ["Too small: expected array to have >={n:num} item{_}", "Додайте щонайменше {n} {n|рядок|рядки|рядків}", "Add at least {n} {n|item|items}"],
  ["Too big: expected array to have <={n:num} item{_}", "Можна додати не більше ніж {n} {n|рядок|рядки|рядків}", "Add at most {n} {n|item|items}"],
  ["Too small: expected {_} to be >={n:num}", "Має бути не менше ніж {n}", "It has to be at least {n}"],
  ["Too small: expected {_} to be >{n:num}", "Має бути більше ніж {n}", "It has to be more than {n}"],
  ["Too big: expected {_} to be <={n:num}", "Має бути не більше ніж {n}", "It has to be at most {n}"],
  ["Too big: expected {_} to be <{n:num}", "Має бути менше ніж {n}", "It has to be less than {n}"],
  ["Invalid string: {_}", "Неправильний формат", "The format is wrong"],
  ["Invalid URL", "Це не схоже на адресу сайту", "This is not a web address"],
  ["Invalid email address", "Це не схоже на адресу пошти", "This is not an email address"],
  ["Invalid ISO {_}", "Неправильна дата або час", "The date or time is wrong"],
  ["Invalid number: must be a multiple of {n:num}", "Число має бути кратним {n}", "The number has to be a multiple of {n}"],
  ["Unrecognized key{_}: {_}", "Панель і сервер різних версій. Оновіть сторінку.", "The panel and the server have different versions. Refresh the page."],
];
