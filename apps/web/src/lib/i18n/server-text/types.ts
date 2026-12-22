/**
 * What the server says, in the panel's language: `[server's text, Ukrainian, plainer English (optional)]`.
 * To add an error: write it on the server in English, then add its line here, in the file of its area.
 * `test/server-text.test.ts` reads the server's source and fails while a line is missing.
 *
 * The server's text is copied from its source with a slot for each `${…}`:
 *  {name}       as it came
 *  {n:num}      a number, written the way the language writes it
 *  {n:usd}      a number with "$" before it in the source text
 *  {n:money}    a dollar amount whose "$" comes from the value
 *  {at:time}    a UTC time, shown in the viewer's time zone
 *  {id:short}   an address or a hash, shortened
 *  {names:list} "A, B and C"
 *  {why:say}    another text of the server's, worded by the same table
 *  {who:name}   a name, or one of the server's own words in its place ("the pot")
 *  {_}          anything or nothing, left out (an English plural, a technical part)
 * A wording names its slots without the kind. `{n|рядок|рядки|рядків}` picks the word's form
 * for the number in {n} (two forms in English).
 */
export type ServerTextEntry = readonly [server: string, uk: string, en?: string];
export type ServerTextTable = readonly ServerTextEntry[];
