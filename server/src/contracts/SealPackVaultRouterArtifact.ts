// Auto-generated from audited Foundry build artifact — do not hand-edit.
export const SEALPACK_VAULT_ROUTER_ABI = [
  {
    "type": "constructor",
    "inputs": [
      {
        "name": "admin",
        "type": "address",
        "internalType": "address"
      },
      {
        "name": "relayer",
        "type": "address",
        "internalType": "address"
      },
      {
        "name": "pauser",
        "type": "address",
        "internalType": "address"
      }
    ],
    "stateMutability": "nonpayable"
  },
  {
    "type": "function",
    "name": "DEFAULT_ADMIN_ROLE",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "bytes32",
        "internalType": "bytes32"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "MAX_ESCROW_TIMEOUT",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "MAX_MACHINE_PRICE_USDC6",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "MIN_ESCROW_TIMEOUT",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "NATIVE_SCALE",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "PAUSER_ROLE",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "bytes32",
        "internalType": "bytes32"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "RELAYER_ROLE",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "bytes32",
        "internalType": "bytes32"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "availableLiquidityUsdc6",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "claimRefund",
    "inputs": [
      {
        "name": "orderId",
        "type": "bytes32",
        "internalType": "bytes32"
      }
    ],
    "outputs": [],
    "stateMutability": "nonpayable"
  },
  {
    "type": "function",
    "name": "contributeVault",
    "inputs": [
      {
        "name": "vaultIdHash",
        "type": "bytes32",
        "internalType": "bytes32"
      },
      {
        "name": "walrusCommitHash",
        "type": "bytes32",
        "internalType": "bytes32"
      }
    ],
    "outputs": [
      {
        "name": "orderId",
        "type": "bytes32",
        "internalType": "bytes32"
      }
    ],
    "stateMutability": "payable"
  },
  {
    "type": "function",
    "name": "contributeVaultWithERC20",
    "inputs": [
      {
        "name": "vaultIdHash",
        "type": "bytes32",
        "internalType": "bytes32"
      },
      {
        "name": "amountUsdc6",
        "type": "uint256",
        "internalType": "uint256"
      },
      {
        "name": "walrusCommitHash",
        "type": "bytes32",
        "internalType": "bytes32"
      }
    ],
    "outputs": [
      {
        "name": "orderId",
        "type": "bytes32",
        "internalType": "bytes32"
      }
    ],
    "stateMutability": "nonpayable"
  },
  {
    "type": "function",
    "name": "createBattle",
    "inputs": [
      {
        "name": "battleIdHash",
        "type": "bytes32",
        "internalType": "bytes32"
      },
      {
        "name": "machineId",
        "type": "uint8",
        "internalType": "uint8"
      },
      {
        "name": "packCount",
        "type": "uint8",
        "internalType": "uint8"
      }
    ],
    "outputs": [
      {
        "name": "orderId",
        "type": "bytes32",
        "internalType": "bytes32"
      }
    ],
    "stateMutability": "payable"
  },
  {
    "type": "function",
    "name": "createBattleWithERC20",
    "inputs": [
      {
        "name": "battleIdHash",
        "type": "bytes32",
        "internalType": "bytes32"
      },
      {
        "name": "machineId",
        "type": "uint8",
        "internalType": "uint8"
      },
      {
        "name": "packCount",
        "type": "uint8",
        "internalType": "uint8"
      }
    ],
    "outputs": [
      {
        "name": "orderId",
        "type": "bytes32",
        "internalType": "bytes32"
      }
    ],
    "stateMutability": "nonpayable"
  },
  {
    "type": "function",
    "name": "createGiftPack",
    "inputs": [
      {
        "name": "giftIdHash",
        "type": "bytes32",
        "internalType": "bytes32"
      },
      {
        "name": "recipient",
        "type": "address",
        "internalType": "address"
      },
      {
        "name": "machineId",
        "type": "uint8",
        "internalType": "uint8"
      },
      {
        "name": "packCount",
        "type": "uint8",
        "internalType": "uint8"
      }
    ],
    "outputs": [
      {
        "name": "orderId",
        "type": "bytes32",
        "internalType": "bytes32"
      }
    ],
    "stateMutability": "payable"
  },
  {
    "type": "function",
    "name": "createGiftPackWithERC20",
    "inputs": [
      {
        "name": "giftIdHash",
        "type": "bytes32",
        "internalType": "bytes32"
      },
      {
        "name": "recipient",
        "type": "address",
        "internalType": "address"
      },
      {
        "name": "machineId",
        "type": "uint8",
        "internalType": "uint8"
      },
      {
        "name": "packCount",
        "type": "uint8",
        "internalType": "uint8"
      }
    ],
    "outputs": [
      {
        "name": "orderId",
        "type": "bytes32",
        "internalType": "bytes32"
      }
    ],
    "stateMutability": "nonpayable"
  },
  {
    "type": "function",
    "name": "dailyBuybackCapUsdc6",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "dailyBuybackSpent",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "dailyWindowStart",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "depositLiquidity",
    "inputs": [],
    "outputs": [],
    "stateMutability": "payable"
  },
  {
    "type": "function",
    "name": "depositLiquidityERC20",
    "inputs": [
      {
        "name": "amountUsdc6",
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "outputs": [],
    "stateMutability": "nonpayable"
  },
  {
    "type": "function",
    "name": "escrowTimeout",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "executeBuyback",
    "inputs": [
      {
        "name": "pullIdHash",
        "type": "bytes32",
        "internalType": "bytes32"
      },
      {
        "name": "recipient",
        "type": "address",
        "internalType": "address"
      },
      {
        "name": "amountUsdc6",
        "type": "uint256",
        "internalType": "uint256"
      },
      {
        "name": "walrusRevealSha256",
        "type": "bytes32",
        "internalType": "bytes32"
      }
    ],
    "outputs": [],
    "stateMutability": "nonpayable"
  },
  {
    "type": "function",
    "name": "getOrder",
    "inputs": [
      {
        "name": "orderId",
        "type": "bytes32",
        "internalType": "bytes32"
      }
    ],
    "outputs": [
      {
        "name": "order",
        "type": "tuple",
        "internalType": "struct SealPackVaultRouter.Order",
        "components": [
          {
            "name": "payer",
            "type": "address",
            "internalType": "address"
          },
          {
            "name": "kind",
            "type": "uint8",
            "internalType": "enum SealPackVaultRouter.OrderKind"
          },
          {
            "name": "status",
            "type": "uint8",
            "internalType": "enum SealPackVaultRouter.OrderStatus"
          },
          {
            "name": "paidNative",
            "type": "bool",
            "internalType": "bool"
          },
          {
            "name": "machineId",
            "type": "uint8",
            "internalType": "uint8"
          },
          {
            "name": "packCount",
            "type": "uint8",
            "internalType": "uint8"
          },
          {
            "name": "amountUsdc6",
            "type": "uint256",
            "internalType": "uint256"
          },
          {
            "name": "refundAfter",
            "type": "uint64",
            "internalType": "uint64"
          },
          {
            "name": "refId",
            "type": "bytes32",
            "internalType": "bytes32"
          },
          {
            "name": "walrusCommitHash",
            "type": "bytes32",
            "internalType": "bytes32"
          },
          {
            "name": "recipient",
            "type": "address",
            "internalType": "address"
          }
        ]
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "getRoleAdmin",
    "inputs": [
      {
        "name": "role",
        "type": "bytes32",
        "internalType": "bytes32"
      }
    ],
    "outputs": [
      {
        "name": "",
        "type": "bytes32",
        "internalType": "bytes32"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "grantRole",
    "inputs": [
      {
        "name": "role",
        "type": "bytes32",
        "internalType": "bytes32"
      },
      {
        "name": "account",
        "type": "address",
        "internalType": "address"
      }
    ],
    "outputs": [],
    "stateMutability": "nonpayable"
  },
  {
    "type": "function",
    "name": "hasRole",
    "inputs": [
      {
        "name": "role",
        "type": "bytes32",
        "internalType": "bytes32"
      },
      {
        "name": "account",
        "type": "address",
        "internalType": "address"
      }
    ],
    "outputs": [
      {
        "name": "",
        "type": "bool",
        "internalType": "bool"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "isSolvent",
    "inputs": [],
    "outputs": [
      {
        "name": "solvent",
        "type": "bool",
        "internalType": "bool"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "joinBattle",
    "inputs": [
      {
        "name": "battleIdHash",
        "type": "bytes32",
        "internalType": "bytes32"
      }
    ],
    "outputs": [
      {
        "name": "orderId",
        "type": "bytes32",
        "internalType": "bytes32"
      }
    ],
    "stateMutability": "payable"
  },
  {
    "type": "function",
    "name": "joinBattleWithERC20",
    "inputs": [
      {
        "name": "battleIdHash",
        "type": "bytes32",
        "internalType": "bytes32"
      },
      {
        "name": "amountUsdc6",
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "outputs": [
      {
        "name": "orderId",
        "type": "bytes32",
        "internalType": "bytes32"
      }
    ],
    "stateMutability": "nonpayable"
  },
  {
    "type": "function",
    "name": "lockedEscrowUsdc6",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "machinePrices",
    "inputs": [
      {
        "name": "",
        "type": "uint8",
        "internalType": "uint8"
      }
    ],
    "outputs": [
      {
        "name": "",
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "maxSingleBuybackUsdc6",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "minVaultContributionUsdc6",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "nextOrderId",
    "inputs": [
      {
        "name": "payer",
        "type": "address",
        "internalType": "address"
      },
      {
        "name": "kind",
        "type": "uint8",
        "internalType": "enum SealPackVaultRouter.OrderKind"
      },
      {
        "name": "refId",
        "type": "bytes32",
        "internalType": "bytes32"
      }
    ],
    "outputs": [
      {
        "name": "orderId",
        "type": "bytes32",
        "internalType": "bytes32"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "openPack",
    "inputs": [
      {
        "name": "machineId",
        "type": "uint8",
        "internalType": "uint8"
      },
      {
        "name": "packCount",
        "type": "uint8",
        "internalType": "uint8"
      },
      {
        "name": "poolIdHash",
        "type": "bytes32",
        "internalType": "bytes32"
      },
      {
        "name": "walrusCommitHash",
        "type": "bytes32",
        "internalType": "bytes32"
      }
    ],
    "outputs": [
      {
        "name": "orderId",
        "type": "bytes32",
        "internalType": "bytes32"
      }
    ],
    "stateMutability": "payable"
  },
  {
    "type": "function",
    "name": "openPackWithERC20",
    "inputs": [
      {
        "name": "machineId",
        "type": "uint8",
        "internalType": "uint8"
      },
      {
        "name": "packCount",
        "type": "uint8",
        "internalType": "uint8"
      },
      {
        "name": "poolIdHash",
        "type": "bytes32",
        "internalType": "bytes32"
      },
      {
        "name": "walrusCommitHash",
        "type": "bytes32",
        "internalType": "bytes32"
      }
    ],
    "outputs": [
      {
        "name": "orderId",
        "type": "bytes32",
        "internalType": "bytes32"
      }
    ],
    "stateMutability": "nonpayable"
  },
  {
    "type": "function",
    "name": "orderNonce",
    "inputs": [
      {
        "name": "",
        "type": "address",
        "internalType": "address"
      }
    ],
    "outputs": [
      {
        "name": "",
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "pause",
    "inputs": [],
    "outputs": [],
    "stateMutability": "nonpayable"
  },
  {
    "type": "function",
    "name": "paused",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "bool",
        "internalType": "bool"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "relayerRefund",
    "inputs": [
      {
        "name": "orderId",
        "type": "bytes32",
        "internalType": "bytes32"
      },
      {
        "name": "reason",
        "type": "string",
        "internalType": "string"
      }
    ],
    "outputs": [],
    "stateMutability": "nonpayable"
  },
  {
    "type": "function",
    "name": "renounceRole",
    "inputs": [
      {
        "name": "role",
        "type": "bytes32",
        "internalType": "bytes32"
      },
      {
        "name": "callerConfirmation",
        "type": "address",
        "internalType": "address"
      }
    ],
    "outputs": [],
    "stateMutability": "nonpayable"
  },
  {
    "type": "function",
    "name": "revokeRole",
    "inputs": [
      {
        "name": "role",
        "type": "bytes32",
        "internalType": "bytes32"
      },
      {
        "name": "account",
        "type": "address",
        "internalType": "address"
      }
    ],
    "outputs": [],
    "stateMutability": "nonpayable"
  },
  {
    "type": "function",
    "name": "setBuybackLimits",
    "inputs": [
      {
        "name": "maxSingle",
        "type": "uint256",
        "internalType": "uint256"
      },
      {
        "name": "dailyCap",
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "outputs": [],
    "stateMutability": "nonpayable"
  },
  {
    "type": "function",
    "name": "setEscrowTimeout",
    "inputs": [
      {
        "name": "timeout",
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "outputs": [],
    "stateMutability": "nonpayable"
  },
  {
    "type": "function",
    "name": "setMachinePrice",
    "inputs": [
      {
        "name": "machineId",
        "type": "uint8",
        "internalType": "uint8"
      },
      {
        "name": "priceUsdc6",
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "outputs": [],
    "stateMutability": "nonpayable"
  },
  {
    "type": "function",
    "name": "setMinVaultContributionUsdc6",
    "inputs": [
      {
        "name": "amountUsdc6",
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "outputs": [],
    "stateMutability": "nonpayable"
  },
  {
    "type": "function",
    "name": "settleOrder",
    "inputs": [
      {
        "name": "orderId",
        "type": "bytes32",
        "internalType": "bytes32"
      },
      {
        "name": "walrusRevealSha256",
        "type": "bytes32",
        "internalType": "bytes32"
      }
    ],
    "outputs": [],
    "stateMutability": "nonpayable"
  },
  {
    "type": "function",
    "name": "supportsInterface",
    "inputs": [
      {
        "name": "interfaceId",
        "type": "bytes4",
        "internalType": "bytes4"
      }
    ],
    "outputs": [
      {
        "name": "",
        "type": "bool",
        "internalType": "bool"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "totalAccountedUsdc6",
    "inputs": [],
    "outputs": [
      {
        "name": "amountUsdc6",
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "unpause",
    "inputs": [],
    "outputs": [],
    "stateMutability": "nonpayable"
  },
  {
    "type": "function",
    "name": "usdc",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "address",
        "internalType": "contract IERC20"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "usdcBalance",
    "inputs": [],
    "outputs": [
      {
        "name": "amountUsdc6",
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "usedBuybacks",
    "inputs": [
      {
        "name": "",
        "type": "bytes32",
        "internalType": "bytes32"
      }
    ],
    "outputs": [
      {
        "name": "",
        "type": "bool",
        "internalType": "bool"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "withdrawSurplus",
    "inputs": [
      {
        "name": "to",
        "type": "address",
        "internalType": "address"
      },
      {
        "name": "amountUsdc6",
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "outputs": [],
    "stateMutability": "nonpayable"
  },
  {
    "type": "event",
    "name": "BuybackLimitsUpdated",
    "inputs": [
      {
        "name": "maxSingle",
        "type": "uint256",
        "indexed": false,
        "internalType": "uint256"
      },
      {
        "name": "dailyCap",
        "type": "uint256",
        "indexed": false,
        "internalType": "uint256"
      }
    ],
    "anonymous": false
  },
  {
    "type": "event",
    "name": "BuybackPaid",
    "inputs": [
      {
        "name": "pullIdHash",
        "type": "bytes32",
        "indexed": true,
        "internalType": "bytes32"
      },
      {
        "name": "recipient",
        "type": "address",
        "indexed": true,
        "internalType": "address"
      },
      {
        "name": "amountUsdc6",
        "type": "uint256",
        "indexed": false,
        "internalType": "uint256"
      },
      {
        "name": "walrusRevealSha256",
        "type": "bytes32",
        "indexed": false,
        "internalType": "bytes32"
      }
    ],
    "anonymous": false
  },
  {
    "type": "event",
    "name": "EscrowTimeoutUpdated",
    "inputs": [
      {
        "name": "timeout",
        "type": "uint256",
        "indexed": false,
        "internalType": "uint256"
      }
    ],
    "anonymous": false
  },
  {
    "type": "event",
    "name": "GiftPackEscrowed",
    "inputs": [
      {
        "name": "orderId",
        "type": "bytes32",
        "indexed": true,
        "internalType": "bytes32"
      },
      {
        "name": "giftIdHash",
        "type": "bytes32",
        "indexed": true,
        "internalType": "bytes32"
      },
      {
        "name": "recipient",
        "type": "address",
        "indexed": true,
        "internalType": "address"
      }
    ],
    "anonymous": false
  },
  {
    "type": "event",
    "name": "LiquidityDeposited",
    "inputs": [
      {
        "name": "depositor",
        "type": "address",
        "indexed": true,
        "internalType": "address"
      },
      {
        "name": "amountUsdc6",
        "type": "uint256",
        "indexed": false,
        "internalType": "uint256"
      },
      {
        "name": "paidNative",
        "type": "bool",
        "indexed": false,
        "internalType": "bool"
      }
    ],
    "anonymous": false
  },
  {
    "type": "event",
    "name": "MachinePriceUpdated",
    "inputs": [
      {
        "name": "machineId",
        "type": "uint8",
        "indexed": true,
        "internalType": "uint8"
      },
      {
        "name": "priceUsdc6",
        "type": "uint256",
        "indexed": false,
        "internalType": "uint256"
      }
    ],
    "anonymous": false
  },
  {
    "type": "event",
    "name": "MinVaultContributionUpdated",
    "inputs": [
      {
        "name": "amountUsdc6",
        "type": "uint256",
        "indexed": false,
        "internalType": "uint256"
      }
    ],
    "anonymous": false
  },
  {
    "type": "event",
    "name": "OrderEscrowed",
    "inputs": [
      {
        "name": "orderId",
        "type": "bytes32",
        "indexed": true,
        "internalType": "bytes32"
      },
      {
        "name": "kind",
        "type": "uint8",
        "indexed": true,
        "internalType": "enum SealPackVaultRouter.OrderKind"
      },
      {
        "name": "payer",
        "type": "address",
        "indexed": true,
        "internalType": "address"
      },
      {
        "name": "amountUsdc6",
        "type": "uint256",
        "indexed": false,
        "internalType": "uint256"
      },
      {
        "name": "machineId",
        "type": "uint8",
        "indexed": false,
        "internalType": "uint8"
      },
      {
        "name": "packCount",
        "type": "uint8",
        "indexed": false,
        "internalType": "uint8"
      },
      {
        "name": "refId",
        "type": "bytes32",
        "indexed": false,
        "internalType": "bytes32"
      },
      {
        "name": "walrusCommitHash",
        "type": "bytes32",
        "indexed": false,
        "internalType": "bytes32"
      },
      {
        "name": "refundAfter",
        "type": "uint64",
        "indexed": false,
        "internalType": "uint64"
      }
    ],
    "anonymous": false
  },
  {
    "type": "event",
    "name": "OrderRefunded",
    "inputs": [
      {
        "name": "orderId",
        "type": "bytes32",
        "indexed": true,
        "internalType": "bytes32"
      },
      {
        "name": "payer",
        "type": "address",
        "indexed": true,
        "internalType": "address"
      },
      {
        "name": "amountUsdc6",
        "type": "uint256",
        "indexed": false,
        "internalType": "uint256"
      },
      {
        "name": "byRelayer",
        "type": "bool",
        "indexed": false,
        "internalType": "bool"
      },
      {
        "name": "reason",
        "type": "string",
        "indexed": false,
        "internalType": "string"
      }
    ],
    "anonymous": false
  },
  {
    "type": "event",
    "name": "OrderSettled",
    "inputs": [
      {
        "name": "orderId",
        "type": "bytes32",
        "indexed": true,
        "internalType": "bytes32"
      },
      {
        "name": "kind",
        "type": "uint8",
        "indexed": true,
        "internalType": "enum SealPackVaultRouter.OrderKind"
      },
      {
        "name": "amountUsdc6",
        "type": "uint256",
        "indexed": false,
        "internalType": "uint256"
      },
      {
        "name": "walrusRevealSha256",
        "type": "bytes32",
        "indexed": false,
        "internalType": "bytes32"
      }
    ],
    "anonymous": false
  },
  {
    "type": "event",
    "name": "Paused",
    "inputs": [
      {
        "name": "account",
        "type": "address",
        "indexed": false,
        "internalType": "address"
      }
    ],
    "anonymous": false
  },
  {
    "type": "event",
    "name": "RoleAdminChanged",
    "inputs": [
      {
        "name": "role",
        "type": "bytes32",
        "indexed": true,
        "internalType": "bytes32"
      },
      {
        "name": "previousAdminRole",
        "type": "bytes32",
        "indexed": true,
        "internalType": "bytes32"
      },
      {
        "name": "newAdminRole",
        "type": "bytes32",
        "indexed": true,
        "internalType": "bytes32"
      }
    ],
    "anonymous": false
  },
  {
    "type": "event",
    "name": "RoleGranted",
    "inputs": [
      {
        "name": "role",
        "type": "bytes32",
        "indexed": true,
        "internalType": "bytes32"
      },
      {
        "name": "account",
        "type": "address",
        "indexed": true,
        "internalType": "address"
      },
      {
        "name": "sender",
        "type": "address",
        "indexed": true,
        "internalType": "address"
      }
    ],
    "anonymous": false
  },
  {
    "type": "event",
    "name": "RoleRevoked",
    "inputs": [
      {
        "name": "role",
        "type": "bytes32",
        "indexed": true,
        "internalType": "bytes32"
      },
      {
        "name": "account",
        "type": "address",
        "indexed": true,
        "internalType": "address"
      },
      {
        "name": "sender",
        "type": "address",
        "indexed": true,
        "internalType": "address"
      }
    ],
    "anonymous": false
  },
  {
    "type": "event",
    "name": "SurplusWithdrawn",
    "inputs": [
      {
        "name": "to",
        "type": "address",
        "indexed": true,
        "internalType": "address"
      },
      {
        "name": "amountUsdc6",
        "type": "uint256",
        "indexed": false,
        "internalType": "uint256"
      }
    ],
    "anonymous": false
  },
  {
    "type": "event",
    "name": "Unpaused",
    "inputs": [
      {
        "name": "account",
        "type": "address",
        "indexed": false,
        "internalType": "address"
      }
    ],
    "anonymous": false
  },
  {
    "type": "error",
    "name": "AccessControlBadConfirmation",
    "inputs": []
  },
  {
    "type": "error",
    "name": "AccessControlUnauthorizedAccount",
    "inputs": [
      {
        "name": "account",
        "type": "address",
        "internalType": "address"
      },
      {
        "name": "neededRole",
        "type": "bytes32",
        "internalType": "bytes32"
      }
    ]
  },
  {
    "type": "error",
    "name": "BuybackAlreadyUsed",
    "inputs": [
      {
        "name": "pullIdHash",
        "type": "bytes32",
        "internalType": "bytes32"
      }
    ]
  },
  {
    "type": "error",
    "name": "ContributionTooSmall",
    "inputs": [
      {
        "name": "supplied",
        "type": "uint256",
        "internalType": "uint256"
      },
      {
        "name": "minimum",
        "type": "uint256",
        "internalType": "uint256"
      }
    ]
  },
  {
    "type": "error",
    "name": "DailyBuybackLimitExceeded",
    "inputs": [
      {
        "name": "requested",
        "type": "uint256",
        "internalType": "uint256"
      },
      {
        "name": "remaining",
        "type": "uint256",
        "internalType": "uint256"
      }
    ]
  },
  {
    "type": "error",
    "name": "DustNotAllowed",
    "inputs": [
      {
        "name": "supplied",
        "type": "uint256",
        "internalType": "uint256"
      },
      {
        "name": "requiredMultiple",
        "type": "uint256",
        "internalType": "uint256"
      }
    ]
  },
  {
    "type": "error",
    "name": "EnforcedPause",
    "inputs": []
  },
  {
    "type": "error",
    "name": "ExpectedPause",
    "inputs": []
  },
  {
    "type": "error",
    "name": "IncorrectPayment",
    "inputs": [
      {
        "name": "supplied",
        "type": "uint256",
        "internalType": "uint256"
      },
      {
        "name": "expected",
        "type": "uint256",
        "internalType": "uint256"
      }
    ]
  },
  {
    "type": "error",
    "name": "InsufficientLiquidity",
    "inputs": [
      {
        "name": "requested",
        "type": "uint256",
        "internalType": "uint256"
      },
      {
        "name": "available",
        "type": "uint256",
        "internalType": "uint256"
      }
    ]
  },
  {
    "type": "error",
    "name": "InvalidBuybackLimits",
    "inputs": [
      {
        "name": "singleMaximum",
        "type": "uint256",
        "internalType": "uint256"
      },
      {
        "name": "dailyCap",
        "type": "uint256",
        "internalType": "uint256"
      }
    ]
  },
  {
    "type": "error",
    "name": "InvalidEscrowTimeout",
    "inputs": [
      {
        "name": "supplied",
        "type": "uint256",
        "internalType": "uint256"
      },
      {
        "name": "minimum",
        "type": "uint256",
        "internalType": "uint256"
      },
      {
        "name": "maximum",
        "type": "uint256",
        "internalType": "uint256"
      }
    ]
  },
  {
    "type": "error",
    "name": "InvalidPackCount",
    "inputs": [
      {
        "name": "supplied",
        "type": "uint8",
        "internalType": "uint8"
      }
    ]
  },
  {
    "type": "error",
    "name": "InvalidUsdcDecimals",
    "inputs": [
      {
        "name": "supplied",
        "type": "uint8",
        "internalType": "uint8"
      }
    ]
  },
  {
    "type": "error",
    "name": "MachineDisabled",
    "inputs": [
      {
        "name": "machineId",
        "type": "uint8",
        "internalType": "uint8"
      }
    ]
  },
  {
    "type": "error",
    "name": "MachinePriceTooHigh",
    "inputs": [
      {
        "name": "supplied",
        "type": "uint256",
        "internalType": "uint256"
      },
      {
        "name": "maximum",
        "type": "uint256",
        "internalType": "uint256"
      }
    ]
  },
  {
    "type": "error",
    "name": "NotPayer",
    "inputs": [
      {
        "name": "caller",
        "type": "address",
        "internalType": "address"
      },
      {
        "name": "payer",
        "type": "address",
        "internalType": "address"
      }
    ]
  },
  {
    "type": "error",
    "name": "OrderAlreadyExists",
    "inputs": [
      {
        "name": "orderId",
        "type": "bytes32",
        "internalType": "bytes32"
      }
    ]
  },
  {
    "type": "error",
    "name": "OrderExpired",
    "inputs": [
      {
        "name": "refundAfter",
        "type": "uint64",
        "internalType": "uint64"
      }
    ]
  },
  {
    "type": "error",
    "name": "OrderNotPending",
    "inputs": [
      {
        "name": "status",
        "type": "uint8",
        "internalType": "enum SealPackVaultRouter.OrderStatus"
      }
    ]
  },
  {
    "type": "error",
    "name": "ReentrancyGuardReentrantCall",
    "inputs": []
  },
  {
    "type": "error",
    "name": "RefundNotReady",
    "inputs": [
      {
        "name": "refundAfter",
        "type": "uint64",
        "internalType": "uint64"
      }
    ]
  },
  {
    "type": "error",
    "name": "SafeERC20FailedOperation",
    "inputs": [
      {
        "name": "token",
        "type": "address",
        "internalType": "address"
      }
    ]
  },
  {
    "type": "error",
    "name": "SingleBuybackLimitExceeded",
    "inputs": [
      {
        "name": "requested",
        "type": "uint256",
        "internalType": "uint256"
      },
      {
        "name": "maxAllowed",
        "type": "uint256",
        "internalType": "uint256"
      }
    ]
  },
  {
    "type": "error",
    "name": "TimestampOverflow",
    "inputs": [
      {
        "name": "supplied",
        "type": "uint256",
        "internalType": "uint256"
      },
      {
        "name": "maximum",
        "type": "uint256",
        "internalType": "uint256"
      }
    ]
  },
  {
    "type": "error",
    "name": "TransferAmountMismatch",
    "inputs": [
      {
        "name": "expected",
        "type": "uint256",
        "internalType": "uint256"
      },
      {
        "name": "received",
        "type": "uint256",
        "internalType": "uint256"
      }
    ]
  },
  {
    "type": "error",
    "name": "ZeroAddress",
    "inputs": []
  },
  {
    "type": "error",
    "name": "ZeroAmount",
    "inputs": []
  }
] as const;

export const SEALPACK_VAULT_ROUTER_BYTECODE = "0x6080604052620186a0600855610e106009556305f5e100600a55633b9aca00600b5534801561002c575f5ffd5b50604051612cfe380380612cfe83398101604081905261004b916102fd565b60017f9b779b17422d0df92223018b32b4d1fa46e071723d6817e2486d003becc55f00556001600160a01b038316158061008c57506001600160a01b038216155b8061009e57506001600160a01b038116155b156100bc5760405163d92e233d60e01b815260040160405180910390fd5b5f601b60991b6001600160a01b031663313ce5676040518163ffffffff1660e01b8152600401602060405180830381865afa1580156100fd573d5f5f3e3d5ffd5b505050506040513d601f19601f82011682018060405250810190610121919061033d565b90508060ff166006146101505760405163530dde8160e11b815260ff8216600482015260240160405180910390fd5b61015a5f85610239565b506101857fe2b7fb3b832174769106daebcfd6d1970523240dda11281102db9363b83b0dc484610239565b506101b07f65d7a28e3265b37a6474929f336521b332c1681b933f6cb9f3376673440d862a83610239565b505060026020819052620186a07fac33ff75c19e70fe83507db0d683fd3465c996598dc972688b7ace676c89077b556203d0907fe90b7bceb6e7df5418fb78d8ee546e97c83a08bbccc01a0644d599ccd2a7c2e0555f5250506207a1207f679795a0195a1b76cdebb7c51d74e058aee92919b8c3389af86ef24535e8a28c555042600c55610364565b5f828152602081815260408083206001600160a01b038516845290915281205460ff166102d9575f838152602081815260408083206001600160a01b03861684529091529020805460ff191660011790556102913390565b6001600160a01b0316826001600160a01b0316847f2f8788117e7eff1d82e926ec794901d17c78024a50270940304540a733656f0d60405160405180910390a45060016102dc565b505f5b92915050565b80516001600160a01b03811681146102f8575f5ffd5b919050565b5f5f5f6060848603121561030f575f5ffd5b610318846102e2565b9250610326602085016102e2565b9150610334604085016102e2565b90509250925092565b5f6020828403121561034d575f5ffd5b815160ff8116811461035d575f5ffd5b9392505050565b61298d806103715f395ff3fe608060405260043610610327575f3560e01c80638456cb59116101a3578063c7615bed116100f2578063e265d95e11610092578063e9d1063f1161006d578063e9d1063f14610899578063efe819a1146108c7578063f059eee1146108e6578063f261e46c146108fc575f5ffd5b8063e265d95e14610810578063e47937f01461083b578063e63ab1e914610866575f5ffd5b8063d01a2b41116100cd578063d01a2b41146107bd578063d547741f146107dc578063d60c5f92146107fb578063d7cb93391461064b575f5ffd5b8063c7615bed14610781578063ca593c59146107a0578063cbfce0aa146107a8575f5ffd5b8063a217fddf1161015d578063bb74c13311610138578063bb74c1331461071d578063bce7afa21461073c578063bfee15381461074f578063bff9a1a014610762575f5ffd5b8063a217fddf146106d6578063afa05ca5146106e9578063b4845fff146106fe575f5ffd5b80638456cb59146106375780638505990c1461064b57806391d1485414610663578063926d7d7f1461068257806395a686d5146106a2578063a05d6c3d146106b7575f5ffd5b80635778472a1161027957806368ca1d4a1161021957806371de2ffc116101f457806371de2ffc146105dc57806373688e56146105fb57806373c641471461060f5780637e33952014610622575f5ffd5b806368ca1d4a1461057f578063693789cf1461059e5780636d6f7cae146105bd575f5ffd5b80635ce23950116102545780635ce239501461052e578063605c6d631461054257806360ab7d101461055757806361fa9d961461056c575f5ffd5b80635778472a146104d65780635c4bd1e7146105025780635c975abb14610517575f5ffd5b80632d409524116102e457806336568abe116102bf57806336568abe146104555780633e413bee146104745780633f4ba83a146104a357806342889ea1146104b7575f5ffd5b80632d409524146104045780632f2ff15d146104175780632f6c48e914610436575f5ffd5b806301ffc9a71461032b5780630226592a1461035f5780630badea671461038c57806321b75caf146103ad578063248a9ca3146103c257806324a0cacb146103f0575b5f5ffd5b348015610336575f5ffd5b5061034a6103453660046123f8565b61091b565b60405190151581526020015b60405180910390f35b34801561036a575f5ffd5b5061037e61037936600461241f565b610951565b604051908152602001610356565b348015610397575f5ffd5b506103ab6103a636600461244f565b61097a565b005b3480156103b8575f5ffd5b5061037e60075481565b3480156103cd575f5ffd5b5061037e6103dc366004612477565b5f9081526020819052604090206001015490565b3480156103fb575f5ffd5b5061037e610a10565b61037e61041236600461248e565b610a26565b348015610422575f5ffd5b506103ab6104313660046124dd565b610a59565b348015610441575f5ffd5b506103ab61045036600461241f565b610a83565b348015610460575f5ffd5b506103ab61046f3660046124dd565b610bf1565b34801561047f575f5ffd5b5061048b601b60991b81565b6040516001600160a01b039091168152602001610356565b3480156104ae575f5ffd5b506103ab610c24565b3480156104c2575f5ffd5b506103ab6104d1366004612507565b610c59565b3480156104e1575f5ffd5b506104f56104f0366004612477565b610e96565b6040516103569190612577565b34801561050d575f5ffd5b5061037e600b5481565b348015610522575f5ffd5b5060015460ff1661034a565b348015610539575f5ffd5b5061034a610fad565b34801561054d575f5ffd5b5061037e60095481565b348015610562575f5ffd5b5061037e600a5481565b61037e61057a366004612477565b610fc5565b34801561058a575f5ffd5b506103ab61059936600461264d565b610ffb565b3480156105a9575f5ffd5b5061037e6105b83660046126c2565b6110bc565b3480156105c8575f5ffd5b506103ab6105d7366004612477565b611116565b3480156105e7575f5ffd5b506103ab6105f6366004612477565b6111a8565b348015610606575f5ffd5b5061037e6112a7565b61037e61061d36600461241f565b61130a565b34801561062d575f5ffd5b5061037e60065481565b348015610642575f5ffd5b506103ab611330565b348015610656575f5ffd5b5061037e64e8d4a5100081565b34801561066e575f5ffd5b5061034a61067d3660046124dd565b611362565b34801561068d575f5ffd5b5061037e5f5160206129385f395f51905f5281565b3480156106ad575f5ffd5b5061037e600c5481565b3480156106c2575f5ffd5b506103ab6106d1366004612477565b61138a565b3480156106e1575f5ffd5b5061037e5f81565b3480156106f4575f5ffd5b5061037e600d5481565b348015610709575f5ffd5b506103ab61071836600461270c565b6113f1565b348015610728575f5ffd5b5061037e61073736600461248e565b6114ec565b61037e61074a366004612726565b61150d565b61037e61075d3660046126c2565b61152e565b34801561076d575f5ffd5b506103ab61077c36600461241f565b611577565b34801561078c575f5ffd5b5061037e61079b366004612726565b6115fd565b6103ab61161d565b3480156107b3575f5ffd5b5061037e60085481565b3480156107c8575f5ffd5b5061037e6107d7366004612750565b611694565b3480156107e7575f5ffd5b506103ab6107f63660046124dd565b6116b3565b348015610806575f5ffd5b5061037e61025881565b34801561081b575f5ffd5b5061037e61082a366004612779565b60026020525f908152604090205481565b348015610846575f5ffd5b5061037e610855366004612792565b60036020525f908152604090205481565b348015610871575f5ffd5b5061037e7f65d7a28e3265b37a6474929f336521b332c1681b933f6cb9f3376673440d862a81565b3480156108a4575f5ffd5b5061034a6108b3366004612477565b60046020525f908152604090205460ff1681565b3480156108d2575f5ffd5b5061037e6108e13660046127ab565b6116d7565b3480156108f1575f5ffd5b5061037e6201518081565b348015610907575f5ffd5b506103ab610916366004612477565b611729565b5f6001600160e01b03198216637965db0b60e01b148061094b57506301ffc9a760e01b6001600160e01b03198316145b92915050565b5f61095a6117ac565b6109626117da565b61097060035f8486826117fe565b905061094b6118d4565b5f610984816118fa565b64e8d4a510008211156109bd57604051636170f85f60e11b81526004810183905264e8d4a5100060248201526044015b60405180910390fd5b60ff83165f8181526002602052604090819020849055517f60fc3460dfa15cf38c5274aaf5deadcb883f10d9af9943dc63d60ae73a4879e790610a039085815260200190565b60405180910390a2505050565b5f600754600654610a2191906127fe565b905090565b5f610a2f6117ac565b610a376117da565b610a48600260018585885f80611904565b9050610a526118d4565b9392505050565b5f82815260208190526040902060010154610a73816118fa565b610a7d8383611a1d565b50505050565b5f5160206129385f395f51905f52610a9a816118fa565b610aa26117da565b610aaa6117ac565b5f83815260056020526040902060018154600160a81b900460ff166003811115610ad657610ad661253f565b14610b015780546040516329dae72d60e01b81526109b491600160a81b900460ff1690600401612811565b60028101546001600160401b03164210610b3f576002810154604051635eae19a760e11b81526001600160401b0390911660048201526024016109b4565b805460ff60a81b1916600160a91b1781556001810154600680545f90610b6690849061281f565b90915550506001810154600780545f90610b819084906127fe565b90915550508054600160a01b900460ff166004811115610ba357610ba361253f565b6001820154604080519182526020820186905286917fc6b8a237a2f6f55c4b93afc9eb697393e499bffd3626a02d68824c71a428c418910160405180910390a350610bec6118d4565b505050565b6001600160a01b0381163314610c1a5760405163334bd91960e11b815260040160405180910390fd5b610bec8282611aac565b7f65d7a28e3265b37a6474929f336521b332c1681b933f6cb9f3376673440d862a610c4e816118fa565b610c56611b15565b50565b5f5160206129385f395f51905f52610c70816118fa565b610c786117da565b610c806117ac565b6001600160a01b038416610ca75760405163d92e233d60e01b815260040160405180910390fd5b825f03610cc757604051631f2a200560e01b815260040160405180910390fd5b5f8581526004602052604090205460ff1615610cf95760405163327c9ee760e21b8152600481018690526024016109b4565b600754831115610d2a5760075460405163a17e11d560e01b81526109b4918591600401918252602082015260400190565b600a54831115610d5b57600a546040516386195e6b60e01b81526109b4918591600401918252602082015260400190565b5f600c5462015180610d6d91906127fe565b42101590505f81610d8057600d54610d82565b5f5b9050600b54811180610da0575080600b54610d9d919061281f565b85115b15610de65784600b548211610dc25781600b54610dbd919061281f565b610dc4565b5f5b60405163159814ad60e21b8152600481019290925260248201526044016109b4565b5f878152600460205260409020805460ff191660011790558115610e095742600c555b610e1385826127fe565b600d819055508460075f828254610e2a919061281f565b90915550610e3f9050601b60991b8787611b67565b60408051868152602081018690526001600160a01b0388169189917fcac94394918b0dcdb22feceb602e536121fe17afdc9c9ea7408ffb96bca9c3d5910160405180910390a35050610e8f6118d4565b5050505050565b610e9e61239f565b5f828152600560209081526040918290208251610160810190935280546001600160a01b03811684529091830190600160a01b900460ff166004811115610ee757610ee761253f565b6004811115610ef857610ef861253f565b81528154602090910190600160a81b900460ff166003811115610f1d57610f1d61253f565b6003811115610f2e57610f2e61253f565b8152815460ff600160b01b8204811615156020840152600160b81b820481166040840152600160c01b9091041660608201526001820154608082015260028201546001600160401b031660a0820152600382015460c0820152600482015460e08201526005909101546001600160a01b03166101009091015292915050565b5f610fb6610a10565b610fbe6112a7565b1015905090565b5f610fce6117ac565b610fd66117da565b610fec60036001610fe5611b9c565b855f6117fe565b9050610ff66118d4565b919050565b5f5160206129385f395f51905f52611012816118fa565b61101a6117ac565b5f84815260056020526040902060018154600160a81b900460ff1660038111156110465761104661253f565b146110715780546040516329dae72d60e01b81526109b491600160a81b900460ff1690600401612811565b6110b38582600187878080601f0160208091040260200160405190810160405280939291908181526020018383808284375f92019190915250611c0692505050565b50610a7d6118d4565b5f6110c56117ac565b6110cd6117da565b6001600160a01b0384166110f45760405163d92e233d60e01b815260040160405180910390fd5b61110460045f858589838a611904565b905061110e6118d4565b949350505050565b61111e6117da565b6111266117ac565b805f0361114657604051631f2a200560e01b815260040160405180910390fd5b8060075f82825461115791906127fe565b90915550611166905081611caa565b604080518281525f602082015233917f58f0fb8c73e654cefd96357627a2972a4b4b049b5c91ed233cb2a213efda0480910160405180910390a2610c566118d4565b6111b06117ac565b5f81815260056020526040902080546001600160a01b031633146111fb578054604051632f081df360e01b81523360048201526001600160a01b0390911660248201526044016109b4565b60018154600160a81b900460ff16600381111561121a5761121a61253f565b146112455780546040516329dae72d60e01b81526109b491600160a81b900460ff1690600401612811565b60028101546001600160401b03164210156112845760028101546040516393f3094f60e01b81526001600160401b0390911660048201526024016109b4565b61129e82825f60405180602001604052805f815250611c06565b50610c566118d4565b6040516370a0823160e01b81523060048201525f90601b60991b906370a0823190602401602060405180830381865afa1580156112e6573d5f5f3e3d5ffd5b505050506040513d601f19601f82011682018060405250810190610a219190612832565b5f6113136117ac565b61131b6117da565b610970600180611329611b9c565b86866117fe565b7f65d7a28e3265b37a6474929f336521b332c1681b933f6cb9f3376673440d862a61135a816118fa565b610c56611ddb565b5f918252602082815260408084206001600160a01b0393909316845291905290205460ff1690565b5f611394816118fa565b815f036113b457604051631f2a200560e01b815260040160405180910390fd5b60088290556040518281527ff0c2f7046e5cc93bfa2cfa2bbf036c7d0dcc772fa067ba372a8fd7b70bb7f17d906020015b60405180910390a15050565b5f6113fb816118fa565b6114036117ac565b6001600160a01b03831661142a5760405163d92e233d60e01b815260040160405180910390fd5b815f0361144a57604051631f2a200560e01b815260040160405180910390fd5b60075482111561147b5760075460405163a17e11d560e01b81526109b4918491600401918252602082015260400190565b8160075f82825461148c919061281f565b909155506114a19050601b60991b8484611b67565b826001600160a01b03167fb94528ab6dc2c15743a47b933115b331b7beae78712677f1e345a9f1ae84bbd1836040516114dc91815260200190565b60405180910390a2610bec6118d4565b5f6114f56117ac565b6114fd6117da565b610a4860025f8585888380611904565b5f6115166117ac565b61151e6117da565b6111045f6001878787875f611904565b5f6115376117ac565b61153f6117da565b6001600160a01b0384166115665760405163d92e233d60e01b815260040160405180910390fd5b611104600460018585895f8a611904565b5f611581816118fa565b82158061158d57508183115b156115b5576040516346ee578560e11b815260048101849052602481018390526044016109b4565b600a839055600b82905560408051848152602081018490527f11ee4dd7e2544dc9ed7025b16c4499ddd5b17cc70e4c94f91606cc2271e2de6a910160405180910390a1505050565b5f6116066117ac565b61160e6117da565b6111045f5f878787875f611904565b6116256117da565b61162d6117ac565b5f611636611b9c565b90508060075f82825461164991906127fe565b9091555050604080518281526001602082015233917f58f0fb8c73e654cefd96357627a2972a4b4b049b5c91ed233cb2a213efda0480910160405180910390a2506116926118d4565b565b5f61169d6117ac565b6116a56117da565b610a4860015f8587866117fe565b5f828152602081905260409020600101546116cd816118fa565b610a7d8383611aac565b6001600160a01b0383165f90815260036020908152604080832054905161170a9230924692899289928992909101612849565b6040516020818303038152906040528051906020012090509392505050565b5f611733816118fa565b61025882108061174557506201518082115b156117775760405163129ad43760e11b81526004810183905261025860248201526201518060448201526064016109b4565b60098290556040518281527f9268afc5c0c0d2d9191df00313df2adbea6e033fca9c38387ac289b58c7f820e906020016113e5565b6117b4611e16565b60027f9b779b17422d0df92223018b32b4d1fa46e071723d6817e2486d003becc55f0055565b60015460ff16156116925760405163d93c066560e01b815260040160405180910390fd5b5f835f0361181f57604051631f2a200560e01b815260040160405180910390fd5b60018660048111156118335761183361253f565b148015611841575060085484105b1561186d57600854604051637d90cd1760e11b81526109b4918691600401918252602082015260400190565b61187561239f565b6020810187600481111561188b5761188b61253f565b9081600481111561189e5761189e61253f565b905250851515606082015260c08101859052610100810184905261012081018390526118c981611e58565b979650505050505050565b60017f9b779b17422d0df92223018b32b4d1fa46e071723d6817e2486d003becc55f0055565b610c568133612126565b5f8460ff1660011415801561191d57508460ff16600314155b801561192d57508460ff16600514155b15611950576040516304ea427360e51b815260ff861660048201526024016109b4565b60ff86165f9081526002602052604081205490819003611988576040516353d5e11360e01b815260ff881660048201526024016109b4565b61199061239f565b602081018a60048111156119a6576119a661253f565b908160048111156119b9576119b961253f565b905250881515606082015260ff8089166080830152871660a082018190526119e19083612889565b60c0820152610100810186905261012081018590526001600160a01b038416610140820152611a0f81611e58565b9a9950505050505050505050565b5f611a288383611362565b611aa5575f838152602081815260408083206001600160a01b03861684529091529020805460ff19166001179055611a5d3390565b6001600160a01b0316826001600160a01b0316847f2f8788117e7eff1d82e926ec794901d17c78024a50270940304540a733656f0d60405160405180910390a450600161094b565b505f61094b565b5f611ab78383611362565b15611aa5575f838152602081815260408083206001600160a01b0386168085529252808320805460ff1916905551339286917ff6391f5c32d9c69d2a47ea670b442974b53935d1edc7fd64eb21e047a839171b9190a450600161094b565b611b1d612163565b6001805460ff191690557f5db9ee0a495bf2e6ff9c91a7834c1ba4fdd244a5e8aa4e537bd38aeae4b073aa335b6040516001600160a01b03909116815260200160405180910390a1565b611b748383836001612186565b610bec57604051635274afe760e01b81526001600160a01b03841660048201526024016109b4565b5f345f03611bbd57604051631f2a200560e01b815260040160405180910390fd5b611bcc64e8d4a51000346128b4565b15611bf7576040516316fa011360e21b815234600482015264e8d4a5100060248201526044016109b4565b610a2164e8d4a51000346128c7565b825460ff60a81b1916600360a81b1783556001830154600680545f90611c2d90849061281f565b909155505082546001840154611c5491601b60991b916001600160a01b0390911690611b67565b825460018401546040516001600160a01b039092169186917f01834d6da2e1a9bfd094e2a1701e74d098a2edb62ebcafc62292339e662b620e91611c9c9190879087906128da565b60405180910390a350505050565b6040516370a0823160e01b81523060048201525f90601b60991b906370a0823190602401602060405180830381865afa158015611ce9573d5f5f3e3d5ffd5b505050506040513d601f19601f82011682018060405250810190611d0d9190612832565b9050611d1f601b60991b3330856121e8565b6040516370a0823160e01b81523060048201525f90601b60991b906370a0823190602401602060405180830381865afa158015611d5e573d5f5f3e3d5ffd5b505050506040513d601f19601f82011682018060405250810190611d829190612832565b905081811080611d9b575082611d98838361281f565b14155b15610bec5782828210611db757611db2838361281f565b611db9565b5f5b604051632daa6d9560e21b8152600481019290925260248201526044016109b4565b611de36117da565b6001805460ff1916811790557f62e78cea01bee320cd4e420270b5ea74000d11b0c9f74754ebdbfc544b05a25833611b4a565b7f9b779b17422d0df92223018b32b4d1fa46e071723d6817e2486d003becc55f005460020361169257604051633ee5aeb560e01b815260040160405180910390fd5b5f81606001518015611e7557508160c00151611e72611b9c565b14155b15611eb057611e8964e8d4a51000346128c7565b60c0830151604051630d35e92160e01b8152600481019290925260248201526044016109b4565b5f60095442611ebf91906127fe565b90506001600160401b03811115611ef957604051631a13274f60e31b8152600481018290526001600160401b0360248201526044016109b4565b611f0d3384602001518561010001516116d7565b91505f5f83815260056020526040902054600160a81b900460ff166003811115611f3957611f3961253f565b14611f5a5760405163086371d360e01b8152600481018390526024016109b4565b335f908152600360205260408120805491611f748361291f565b9091555050338352600160408401819052506001600160401b03811660e08401525f828152600560209081526040909120845181546001600160a01b031981166001600160a01b039092169182178355928601518693909183916001600160a81b03191617600160a01b836004811115611ff057611ff061253f565b021790555060408201518154829060ff60a81b1916600160a81b83600381111561201c5761201c61253f565b021790555060608201518154608084015160a085015161ffff60b01b19909216600160b01b9315159390930260ff60b81b191692909217600160b81b60ff938416021760ff60c01b1916600160c01b929091169190910217815560c080830151600183015560e083015160028301805467ffffffffffffffff19166001600160401b039092169190911790556101008301516003830155610120830151600483015561014090920151600590910180546001600160a01b0319166001600160a01b03909216919091179055830151600680545f906120fb9084906127fe565b90915550506060830151612116576121168360c00151611caa565b612120828461221e565b50919050565b6121308282611362565b61215f5760405163e2517d3f60e01b81526001600160a01b0382166004820152602481018390526044016109b4565b5050565b60015460ff1661169257604051638dfc202b60e01b815260040160405180910390fd5b60405163a9059cbb60e01b5f8181526001600160a01b038616600452602485905291602083604481808b5af1925060015f511483166121dc5783831516156121d0573d5f823e3d81fd5b5f873b113d1516831692505b60405250949350505050565b6121f6848484846001612332565b610a7d57604051635274afe760e01b81526001600160a01b03851660048201526024016109b4565b805f01516001600160a01b0316816020015160048111156122415761224161253f565b837fb37e039fa1b237aa4bc21a1d8a9b7ee6cae09bc7725ec3894ce68aedef613a0e8460c0015185608001518660a001518761010001518861012001518960e001516040516122c79695949392919095865260ff9485166020870152929093166040850152606084015260808301919091526001600160401b031660a082015260c00190565b60405180910390a46004816020015160048111156122e7576122e761253f565b0361215f578061014001516001600160a01b0316816101000151837f02ba73098d07a636e48446d3ff9b398444045d699ecb912558e337a9c98df9ab60405160405180910390a45050565b6040516323b872dd60e01b5f8181526001600160a01b038781166004528616602452604485905291602083606481808c5af1925060015f5114831661238e578383151615612382573d5f823e3d81fd5b5f883b113d1516831692505b604052505f60605295945050505050565b6040805161016081019091525f808252602082019081526020015f81525f6020820181905260408201819052606082018190526080820181905260a0820181905260c0820181905260e082018190526101009091015290565b5f60208284031215612408575f5ffd5b81356001600160e01b031981168114610a52575f5ffd5b5f5f60408385031215612430575f5ffd5b50508035926020909101359150565b803560ff81168114610ff6575f5ffd5b5f5f60408385031215612460575f5ffd5b6124698361243f565b946020939093013593505050565b5f60208284031215612487575f5ffd5b5035919050565b5f5f5f606084860312156124a0575f5ffd5b833592506124b06020850161243f565b91506124be6040850161243f565b90509250925092565b80356001600160a01b0381168114610ff6575f5ffd5b5f5f604083850312156124ee575f5ffd5b823591506124fe602084016124c7565b90509250929050565b5f5f5f5f6080858703121561251a575f5ffd5b8435935061252a602086016124c7565b93969395505050506040820135916060013590565b634e487b7160e01b5f52602160045260245ffd5b600581106125635761256361253f565b9052565b600481106125635761256361253f565b81516001600160a01b031681526101608101602083015161259b6020840182612553565b5060408301516125ae6040840182612567565b5060608301516125c2606084018215159052565b5060808301516125d7608084018260ff169052565b5060a08301516125ec60a084018260ff169052565b5060c083015160c083015260e083015161261160e08401826001600160401b03169052565b506101008301516101008301526101208301516101208301526101408301516126466101408401826001600160a01b03169052565b5092915050565b5f5f5f6040848603121561265f575f5ffd5b8335925060208401356001600160401b0381111561267b575f5ffd5b8401601f8101861361268b575f5ffd5b80356001600160401b038111156126a0575f5ffd5b8660208284010111156126b1575f5ffd5b939660209190910195509293505050565b5f5f5f5f608085870312156126d5575f5ffd5b843593506126e5602086016124c7565b92506126f36040860161243f565b91506127016060860161243f565b905092959194509250565b5f5f6040838503121561271d575f5ffd5b612469836124c7565b5f5f5f5f60808587031215612739575f5ffd5b6127428561243f565b935061252a6020860161243f565b5f5f5f60608486031215612762575f5ffd5b505081359360208301359350604090920135919050565b5f60208284031215612789575f5ffd5b610a528261243f565b5f602082840312156127a2575f5ffd5b610a52826124c7565b5f5f5f606084860312156127bd575f5ffd5b6127c6846124c7565b92506020840135600581106127d9575f5ffd5b929592945050506040919091013590565b634e487b7160e01b5f52601160045260245ffd5b8082018082111561094b5761094b6127ea565b6020810161094b8284612567565b8181038181111561094b5761094b6127ea565b5f60208284031215612842575f5ffd5b5051919050565b6001600160a01b038781168252602082018790528516604082015260c081016128756060830186612553565b608082019390935260a00152949350505050565b808202811582820484141761094b5761094b6127ea565b634e487b7160e01b5f52601260045260245ffd5b5f826128c2576128c26128a0565b500690565b5f826128d5576128d56128a0565b500490565b8381528215156020820152606060408201525f82518060608401528060208501608085015e5f608082850101526080601f19601f830116840101915050949350505050565b5f60018201612930576129306127ea565b506001019056fee2b7fb3b832174769106daebcfd6d1970523240dda11281102db9363b83b0dc4a2646970667358221220a265b919cda7d59d807fa01b6b00b446b0676c9c284644fe13ea64882db2788d64736f6c634300081c0033" as const;
