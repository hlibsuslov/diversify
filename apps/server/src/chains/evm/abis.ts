import { parseAbi, parseAbiItem } from "viem";

export const erc20Abi = parseAbi([
  "function balanceOf(address account) view returns (uint256)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function approve(address spender, uint256 amount) returns (bool)",
  "function transfer(address to, uint256 amount) returns (bool)",
  "function decimals() view returns (uint8)",
  "function symbol() view returns (string)",
  "function name() view returns (string)",
  "function owner() view returns (address)",
]);

/** What Multicall3 tells of the block it runs in, so that both are of one state. */
export const blockStateAbi = parseAbi(["function getBlockNumber() view returns (uint256)", "function getEthBalance(address account) view returns (uint256)"]);

/** Pre-standard tokens (MKR, SAI, ...) return bytes32 from symbol() and name(). */
export const erc20Bytes32Abi = parseAbi(["function symbol() view returns (bytes32)", "function name() view returns (bytes32)"]);

export const transferEvent = parseAbiItem("event Transfer(address indexed from, address indexed to, uint256 value)");

/** Uniswap V2 Router02 and PancakeSwap V2 Router share this surface. */
export const v2RouterAbi = parseAbi([
  "function getAmountsOut(uint256 amountIn, address[] path) view returns (uint256[] amounts)",
  "function swapExactTokensForTokensSupportingFeeOnTransferTokens(uint256 amountIn, uint256 amountOutMin, address[] path, address to, uint256 deadline)",
  "function swapExactETHForTokensSupportingFeeOnTransferTokens(uint256 amountOutMin, address[] path, address to, uint256 deadline) payable",
  "function swapExactTokensForETHSupportingFeeOnTransferTokens(uint256 amountIn, uint256 amountOutMin, address[] path, address to, uint256 deadline)",
]);

/** QuoterV2 is identical on Uniswap V3 and PancakeSwap V3; the functions are non-view, so use eth_call. */
export const v3QuoterAbi = parseAbi([
  "function quoteExactInput(bytes path, uint256 amountIn) returns (uint256 amountOut, uint160[] sqrtPriceX96AfterList, uint32[] initializedTicksCrossedList, uint256 gasEstimate)",
]);

export const v3FactoryAbi = parseAbi(["function getPool(address tokenA, address tokenB, uint24 fee) view returns (address pool)"]);

/** Uniswap SwapRouter02: no deadline in the struct, deadline goes through multicall(deadline, data). */
export const swapRouter02Abi = parseAbi([
  "struct ExactInputParams { bytes path; address recipient; uint256 amountIn; uint256 amountOutMinimum; }",
  "function exactInput(ExactInputParams params) payable returns (uint256 amountOut)",
  "function multicall(uint256 deadline, bytes[] data) payable returns (bytes[] results)",
  "function unwrapWETH9(uint256 amountMinimum, address recipient) payable",
]);

/** PancakeSwap V3 SwapRouter: classic Uniswap V3 periphery struct with a deadline. */
export const swapRouterAbi = parseAbi([
  "struct ExactInputParams { bytes path; address recipient; uint256 deadline; uint256 amountIn; uint256 amountOutMinimum; }",
  "function exactInput(ExactInputParams params) payable returns (uint256 amountOut)",
  "function multicall(bytes[] data) payable returns (bytes[] results)",
  "function unwrapWETH9(uint256 amountMinimum, address recipient) payable",
]);

/** Permit2's allowance side: what the Universal Router may pull from a wallet (https://developers.uniswap.org/docs/protocols/permit2/concepts/allowance-transfer). */
export const permit2Abi = parseAbi([
  "function allowance(address owner, address token, address spender) view returns (uint160 amount, uint48 expiration, uint48 nonce)",
  "function approve(address token, address spender, uint160 amount, uint48 expiration)",
]);

/** Wrapped native coin (WETH9 / WBNB): emitted when the router unwraps the swap output before sending the coin on. */
export const withdrawalEvent = parseAbiItem("event Withdrawal(address indexed src, uint256 wad)");
