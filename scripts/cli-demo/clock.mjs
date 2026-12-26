// The demo's hour, the same in the engine and in the command line: a Wednesday with the US market open, so that every recording shows the same.
const RealDate = Date;
process.env.DEMO_BEGAN ??= String(RealDate.now());
const ahead = RealDate.parse("2026-12-23T15:40:00Z") - Number(process.env.DEMO_BEGAN);
globalThis.Date = class extends RealDate {
  constructor(...of) {
    super(...(of.length > 0 ? of : [RealDate.now() + ahead]));
  }
  static now() {
    return RealDate.now() + ahead;
  }
};
