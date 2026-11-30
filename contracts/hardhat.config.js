require("@nomicfoundation/hardhat-ethers");
require("@nomicfoundation/hardhat-chai-matchers");
module.exports = {
  solidity: { version: "0.8.24", settings: { optimizer: { enabled: true, runs: 200 } } },
  networks: {
    // HH_FORK=1 npx hardhat node --port 8599 → a local copy of Robinhood Chain mainnet (chain 4663) for end-to-end tests
    hardhat: process.env.HH_FORK ? { chainId: 4663, hardfork: "cancun", forking: { url: process.env.RPC_URL || "https://rpc.mainnet.chain.robinhood.com" } } : {},
    robinhood: { url: process.env.RPC_URL || "https://rpc.mainnet.chain.robinhood.com", chainId: 4663,
      accounts: process.env.DEPLOYER_KEY ? [process.env.DEPLOYER_KEY] : [] },
  },
};
