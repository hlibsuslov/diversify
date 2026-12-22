import { CHAINS, type ChainKey } from "./chains.ts";

/**
 * Tokens that carry the symbol or the name of a metal, a commodity, a bond or a fund and are not one, by address: copies of real tokens
 * (XAUt, PAXG, USDY, GLDx), coins named after a commodity, one whose issuer stopped (SILV), one trading far under its metal (KAG), and
 * Wormhole's old copy of PAXG. Read on 2026-12-22 from DexScreener searches, each checked against the issuers' own addresses. No list
 * or CoinGecko match makes one of these vouched for. A name nobody listed yet is still refused as unverified: this is for the known ones.
 */
const LOOKALIKES: Partial<Record<ChainKey, ReadonlySet<string>>> = {
  ethereum: new Set([
    "0x0998a022abbd69f026ee0af5361f0888c21e5709", // PAXG, PAX Gold
    "0x2222ad3ae8593b083b93ff762a0d691c7cfb2ac4", // KAG, Kinesis Silver
    "0x499e91ca0053dfa99a3a8ac46f0ca847916d5d16", // KAG, Kinesis Silver
    "0xa42a352593d544858f32bce810a01c8102553b78", // KAG, Kinesis Silver
    "0x28d70f1344aa846d87f94bfa8a827f98767d6db6", // KAG, Kinesis Silver
    "0x3e964f0bcc99fa205101203c2a51ddcda8febc5e", // KAG, Kinesis Silver
    "0x56ba8b58b7d1f6d384a1c4dd553f39ebc8741b8e", // KAG, Kinesis Silver ERC-20
  ]),
  bsc: new Set([
    "0x426c1c971fb00caaf1883bd801323a8becb0c919", // CARAT, AlaskaGoldRush
    "0x4e0adee75bc9d0c2bd9321b004fd0288da877da0", // PD, Palladium
    "0xb561a29746948e80fa5f90732b9fe7717c31ffff", // WTIC, WTI COIN
    "0xc0e5f7a6470d012b5957c7dd05ab29c42c910c87", // USDY, USDY
    "0x801a4c3ea2ebc190ad13d1b54f0552260ea8e227", // TLT, DAO
    "0xc16c291e3525b3e23335aa70d6b54d9663837777", // , Buidl
  ]),
  solana: new Set([
    "BqqwjLdgXzNErmpayZ3AahXNfAq9jGdcPLtjFLeNzVAK", // XAUT, Tether Gold
    "AhJeRCFwLGBiR2GDLysHEf65MYwzxtPpjCazYV6RWg6K", // XAUt, Tether Gold
    "72zXummS9J5VenC71hTUNAmTdB9hxjtuazL9eifnxhqC", // XAUt, Tether Gold
    "XKjAe3oErGyLnnGm5QPyQyZBnrdWVZU17BSizWJHznq", // XAUt, XAUt
    "8PJLdieX9mPcDD4DRebUT7Q9SD2w3MT4AjjVBZVqPuus", // XAUt, Tether Gold
    "XATi52GQHfKXGVpPw3xjPQkr1HmEQnwCytLeuBLTpxQ", // XAUT, XAUT
    "CvuLMpiNq6VdaT7k7P7arU65sW5cu8q1z6hPT4wCzL22", // PAXG, PAX Gold
    "8C9eVFUMvLQNFx3m9S9Fn5fHSMFjsyX17mawN7AWXegs", // PAXG, PAXG
    "Hoc3bzBUm6saNWLogNR6EfcPj9bLgk4x2nKN3LGhrWMv", // PAXG, PAX Gold
    "PAXpQGbDdyBYbq1chTzMQ1aD7pRvZzAZqNhKPrBZab5", // PAXG, PAX Gold
    "DtcXaZgqXeTxFnCv4nN1Cz88C9MSc3h9TCctDmh3GSwQ", // GDOR, Global Digital Oil Reserves
    "DBQnCXghmkAfAiN433MHy8PmvAoSviquukq1MFfzpump", // XAGUSD, SilverFeed
    "Cd2LW9jS2fSaWapLfdx2Ga39SxFvy5MGMMTioxksbonk", // XAG, Digital Silver
    "H6vrwAfKpY8haMFBGxTomExm5JouksyAFHtd5FCfpump", // GLDx, Gold xStock
    "7g8cfkVvA93CxpfBCGiwGcRt3Vec8omdhsFq4WZbpump", // GLDX, GladiusMaximus
    "HTmQz7My6MehV7bjhJ6jde8nDND1yvsz68d24LP7YgUQ", // GP, RuneScape Gold
    "72yxYmhLgDGwdyi2b9GjDynBB6VuG3kDxNKqDbzXh5bi", // WOW, WoW Gold
    "6tQQDDusqCNcivQnPKHKifG9wVi2hXb4T1c4LMB2ogg4", // GOLD, Digital Gold
    "HsKmSy9E31Era9xtD7WkytW4cEScPFdA8B9y7Lxspump", // ticket, Golden Ticket
    "6E8hG4V3aHjgTXLR2qrXkQFri5KFZXfoxCrgjmx2pump", // GCM, Gold Clicker Mining
    "FXNicX9bGp7YX1Ho5eSBXWjpPALL8s1o5Dr3MRpNpump", // GOLD, Gold yield
    "61Wj56QgGyyB966T7YsMzEAKRLcMvJpDbPzjkrCZc4Bi", // COPPERINU, Copper (inu)
    "Jxcey81AbmFetS14a7HVqtVKWrdzziTkZ2MZLVmpump", // WTIC, Energy Substantiation
    "Ge6E2UpyQKYdtZx8FGNsuHL2gYZkS11xsmqm4EV8bonk", // Hormoil, Hormuz Barrel
    "J7Zw7Bqx97wKtxqx9Npy7K4rmn72WNgeT4HkruHf5yqs", // TINFOIL, Tinfoil Cat
    "6N3wghxykHTU1qy9yf1NVR8gQwZa2tR96jWiKMBapump", // FOIL, Foil
    "TpKWxbgjhu3dTbo3vJyeYg8TRqbS6YKcG3CTDVWpump", // NOF, National Oil Fund
    "QfKujhcKT78W2uBFnw9ZFpqngsBj8qPAXYyikAHpump", // NOF, National Oil Fund
    "YaodL8Q4WvioNyVQqQWk3tehoHYZrNLZsHqZZ9jpump", // DOF, Digital Oil Fund
    "jY8DH3P138xCXCEiYLC359TJRwUo2GviQbu6R47pump", // NOAF, National Oil Asset Fund
    "DTeFVRJUnfV66EwhatCLpaoccdSCQSRzhmYU6zGpump", // UOF, United Oil Fund
    "Qeb1SivqnK4W2ARTLhwFK8UCxgycJgGw2wedv7xpump", // GOTF, Global Oil Trust Fund
    "DPaQfq5sFnoqw2Sh9WMmmASFL9LNu6RdtDqwE1tab2tB", // SKBDI, Skibidi Toilet
    "eUdMhm5hm92RvJX3zvCZrrhfYRejkqc2eeRBJfqpump", // NOF, National Oil Fund
    "BBVWqobk4b9HkMtNbuJjZToGGCua7TY1oQo861HtPv7Q", // USOR, U.S Oil
    "GWGu31FB7V23YhnLfg446ALQy7u5Lsh7HnH2V1243ucK", // NOTF, NATIONAL OIL TRUST FUND
    "BrqVaWy5qhUWA41FwBJYJTnbniNUJyAMJiAtnteopump", // U, Uranium
    "792RjYiLSWGr3wBif16rsMUmSE8AgYPAKW8J9tSgRU92", // U, Uranium
    "C5sVNttvzXTnvXdXbkVawQwbXHAERQK91V3Vr4B7pump", // UCAKE, YELLOW CAKE URANIUM $UCAKE
    "iKnL72dKLPt8GMFm88K2jb2Snzye9CNCJBSXv4apump", // UCAKE, YELLOW CAKE URANIUM $UCAKE
    "H6guTPAUPBtGqrcxNMP3f79QV76HyDgoskwRCU57pump", // UCAKE, YELLOW CAKE URANIUM $UCAKE
    "HwHMDLd1TxkMSV7QAXQ6xEMqBaPjowB3smsfrBU4pump", // UCAKE, YELLOW CAKE URANIUM $UCAKE
    "6UXdJE8UuxavHoYKKUsDzfh74gGdLyahxA9L1kktpump", // UCAKE, YELLOW CAKE URANIUM $UCAKE
    "6EwoWmWEhe3kZFL96QgASR35oFmnZ86UPQf8pCAupump", // UCAKE, YELLOW CAKE URANIUM $UCAKE
    "DKwimuQ25MgofDzJbCDRjzSTLy9UWhCJMaahhgEdpump", // UCAKE, YELLOW CAKE URANIUM $UCAKE
    "BKz52xnwkYJtNQkBuPHFBnN7qFZHruydZ6qyybMSpump", // UCAKE, YELLOW CAKE URANIUM $UCAKE
    "BtFhtJ6V4sXT2enZhe6Mqx4SkZNwLKvpFwuF2a8bpump", // UCAKE, YELLOW CAKE URANIUM $UCAKE
    "4hWggHvLk5SdB6aitfrign4FzS7WXgoN1CnoUj2Fpump", // UCAKE, YELLOW CAKE URANIUM $UCAKE
    "6xjxvkHnqQXKkpuKG6MyrZYibsUd1iJjZyAcHv2tpump", // UCAKE, YELLOW CAKE URANIUM $UCAKE
    "7waNy4tYmB4DDwFBffoZxjGU64u7ebA1izQNE4zDpump", // UCAKE, YELLOW CAKE URANIUM $UCAKE
    "D3yecRW7desUBnTBEjP2ZthcPtUHeBhAU7bRQKu3pump", // UCAKE, YELLOW CAKE URANIUM $UCAKE
    "AcZkpbANw6SDFRTG9kvjzqKnTXFcEGDoT8gfSrEzpump", // UCAKE, YELLOW CAKE URANIUM $UCAKE
    "USDYHyrw2xH35RLMYZL4tMaVG7YjBKEsBM1zVhNLwQb", // USDY, XylaFi USD
    "2VFSijQ6Kn1UBMfMWt9TiRjHtiVx6ZvCUMzmkkmUpump", // USDY, Ondo US Dollar Yield
    "8MuTFfgeFCYa7BKMkKzRbxPLjgdEZFfHtNM2XWSfdtH2", // BUIDL, BUIDL
    "SiLVFMgD3eD2rgK628NbTBq9MnuJF5FW2CRaVyTB35L", // SILV, Dominion Silver
    "6Abr3WNWdmz6ZgbqqrcKcMBEzodrp7dytRtiqF7Upump", // SILV, copy of Dominion Silver
    "91D9BXEGYsqjPGWNmzhSesvnz76L8nz4pSTY4FY6surg", // OIL, OLIO
    "C6oFsE8nXRDThzrMEQ5SxaNFGKoyyfWDDVPw37JKvPTe", // PAXG, Wormhole PAXG
  ]),
};

export function isLookalike(chain: ChainKey, address: string): boolean {
  return LOOKALIKES[chain]?.has(CHAINS[chain].kind === "evm" ? address.toLowerCase() : address) ?? false;
}
export const lookalikeKeys = (): string[] => Object.entries(LOOKALIKES).flatMap(([chain, set]) => [...set].map((a) => `${chain}:${a}`));
