// Auto-generated from audited Foundry build artifact — do not hand-edit.
export const SEALPACK_SLAB_ABI = [
  {
    "type": "constructor",
    "inputs": [
      {
        "name": "initialBaseURI",
        "type": "string",
        "internalType": "string"
      },
      {
        "name": "initialCustodian",
        "type": "address",
        "internalType": "address"
      }
    ],
    "stateMutability": "nonpayable"
  },
  {
    "type": "function",
    "name": "acceptVaultCustodian",
    "inputs": [],
    "outputs": [],
    "stateMutability": "nonpayable"
  },
  {
    "type": "function",
    "name": "approve",
    "inputs": [
      {
        "name": "to",
        "type": "address",
        "internalType": "address"
      },
      {
        "name": "tokenId",
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "outputs": [],
    "stateMutability": "nonpayable"
  },
  {
    "type": "function",
    "name": "balanceOf",
    "inputs": [
      {
        "name": "owner",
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
    "name": "baseURI",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "string",
        "internalType": "string"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "burnVaulted",
    "inputs": [
      {
        "name": "tokenId",
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "outputs": [],
    "stateMutability": "nonpayable"
  },
  {
    "type": "function",
    "name": "cancelVaultCustodianTransfer",
    "inputs": [],
    "outputs": [],
    "stateMutability": "nonpayable"
  },
  {
    "type": "function",
    "name": "getApproved",
    "inputs": [
      {
        "name": "tokenId",
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "outputs": [
      {
        "name": "",
        "type": "address",
        "internalType": "address"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "isApprovedForAll",
    "inputs": [
      {
        "name": "owner",
        "type": "address",
        "internalType": "address"
      },
      {
        "name": "operator",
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
    "name": "mintVaulted",
    "inputs": [
      {
        "name": "custodian",
        "type": "address",
        "internalType": "address"
      },
      {
        "name": "cardInstanceId",
        "type": "string",
        "internalType": "string"
      },
      {
        "name": "vaultId",
        "type": "string",
        "internalType": "string"
      },
      {
        "name": "gradingId",
        "type": "string",
        "internalType": "string"
      },
      {
        "name": "walrusSha256",
        "type": "bytes32",
        "internalType": "bytes32"
      },
      {
        "name": "uri",
        "type": "string",
        "internalType": "string"
      }
    ],
    "outputs": [
      {
        "name": "tokenId",
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "stateMutability": "nonpayable"
  },
  {
    "type": "function",
    "name": "name",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "string",
        "internalType": "string"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "nextTokenId",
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
    "name": "ownerOf",
    "inputs": [
      {
        "name": "tokenId",
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "outputs": [
      {
        "name": "owner",
        "type": "address",
        "internalType": "address"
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
    "name": "pauser",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "address",
        "internalType": "address"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "pendingVaultCustodian",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "address",
        "internalType": "address"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "safeTransferFrom",
    "inputs": [
      {
        "name": "from",
        "type": "address",
        "internalType": "address"
      },
      {
        "name": "to",
        "type": "address",
        "internalType": "address"
      },
      {
        "name": "tokenId",
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "outputs": [],
    "stateMutability": "nonpayable"
  },
  {
    "type": "function",
    "name": "safeTransferFrom",
    "inputs": [
      {
        "name": "from",
        "type": "address",
        "internalType": "address"
      },
      {
        "name": "to",
        "type": "address",
        "internalType": "address"
      },
      {
        "name": "tokenId",
        "type": "uint256",
        "internalType": "uint256"
      },
      {
        "name": "data",
        "type": "bytes",
        "internalType": "bytes"
      }
    ],
    "outputs": [],
    "stateMutability": "nonpayable"
  },
  {
    "type": "function",
    "name": "safeWithdrawToWallet",
    "inputs": [
      {
        "name": "tokenId",
        "type": "uint256",
        "internalType": "uint256"
      },
      {
        "name": "recipient",
        "type": "address",
        "internalType": "address"
      }
    ],
    "outputs": [],
    "stateMutability": "nonpayable"
  },
  {
    "type": "function",
    "name": "setApprovalForAll",
    "inputs": [
      {
        "name": "operator",
        "type": "address",
        "internalType": "address"
      },
      {
        "name": "approved",
        "type": "bool",
        "internalType": "bool"
      }
    ],
    "outputs": [],
    "stateMutability": "nonpayable"
  },
  {
    "type": "function",
    "name": "setBaseURI",
    "inputs": [
      {
        "name": "baseUri",
        "type": "string",
        "internalType": "string"
      }
    ],
    "outputs": [],
    "stateMutability": "nonpayable"
  },
  {
    "type": "function",
    "name": "setPauser",
    "inputs": [
      {
        "name": "newPauser",
        "type": "address",
        "internalType": "address"
      }
    ],
    "outputs": [],
    "stateMutability": "nonpayable"
  },
  {
    "type": "function",
    "name": "setTokenURI",
    "inputs": [
      {
        "name": "tokenId",
        "type": "uint256",
        "internalType": "uint256"
      },
      {
        "name": "uri",
        "type": "string",
        "internalType": "string"
      }
    ],
    "outputs": [],
    "stateMutability": "nonpayable"
  },
  {
    "type": "function",
    "name": "setVaultCustodian",
    "inputs": [
      {
        "name": "newCustodian",
        "type": "address",
        "internalType": "address"
      }
    ],
    "outputs": [],
    "stateMutability": "nonpayable"
  },
  {
    "type": "function",
    "name": "slabProvenance",
    "inputs": [
      {
        "name": "",
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "outputs": [
      {
        "name": "cardInstanceHash",
        "type": "bytes32",
        "internalType": "bytes32"
      },
      {
        "name": "walrusSealSha256",
        "type": "bytes32",
        "internalType": "bytes32"
      },
      {
        "name": "vaultId",
        "type": "string",
        "internalType": "string"
      },
      {
        "name": "gradingId",
        "type": "string",
        "internalType": "string"
      },
      {
        "name": "burned",
        "type": "bool",
        "internalType": "bool"
      }
    ],
    "stateMutability": "view"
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
    "stateMutability": "pure"
  },
  {
    "type": "function",
    "name": "symbol",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "string",
        "internalType": "string"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "tokenByCardHash",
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
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "tokenURI",
    "inputs": [
      {
        "name": "tokenId",
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "outputs": [
      {
        "name": "",
        "type": "string",
        "internalType": "string"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "transferFrom",
    "inputs": [
      {
        "name": "from",
        "type": "address",
        "internalType": "address"
      },
      {
        "name": "to",
        "type": "address",
        "internalType": "address"
      },
      {
        "name": "tokenId",
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "outputs": [],
    "stateMutability": "nonpayable"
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
    "name": "vaultCustodian",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "address",
        "internalType": "address"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "withdrawToWallet",
    "inputs": [
      {
        "name": "tokenId",
        "type": "uint256",
        "internalType": "uint256"
      },
      {
        "name": "recipient",
        "type": "address",
        "internalType": "address"
      }
    ],
    "outputs": [],
    "stateMutability": "nonpayable"
  },
  {
    "type": "event",
    "name": "Approval",
    "inputs": [
      {
        "name": "owner",
        "type": "address",
        "indexed": true,
        "internalType": "address"
      },
      {
        "name": "approved",
        "type": "address",
        "indexed": true,
        "internalType": "address"
      },
      {
        "name": "tokenId",
        "type": "uint256",
        "indexed": true,
        "internalType": "uint256"
      }
    ],
    "anonymous": false
  },
  {
    "type": "event",
    "name": "ApprovalForAll",
    "inputs": [
      {
        "name": "owner",
        "type": "address",
        "indexed": true,
        "internalType": "address"
      },
      {
        "name": "operator",
        "type": "address",
        "indexed": true,
        "internalType": "address"
      },
      {
        "name": "approved",
        "type": "bool",
        "indexed": false,
        "internalType": "bool"
      }
    ],
    "anonymous": false
  },
  {
    "type": "event",
    "name": "BaseURIUpdated",
    "inputs": [
      {
        "name": "uri",
        "type": "string",
        "indexed": false,
        "internalType": "string"
      }
    ],
    "anonymous": false
  },
  {
    "type": "event",
    "name": "BatchMetadataUpdate",
    "inputs": [
      {
        "name": "_fromTokenId",
        "type": "uint256",
        "indexed": false,
        "internalType": "uint256"
      },
      {
        "name": "_toTokenId",
        "type": "uint256",
        "indexed": false,
        "internalType": "uint256"
      }
    ],
    "anonymous": false
  },
  {
    "type": "event",
    "name": "MetadataUpdate",
    "inputs": [
      {
        "name": "_tokenId",
        "type": "uint256",
        "indexed": false,
        "internalType": "uint256"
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
    "name": "PauserUpdated",
    "inputs": [
      {
        "name": "previousPauser",
        "type": "address",
        "indexed": true,
        "internalType": "address"
      },
      {
        "name": "newPauser",
        "type": "address",
        "indexed": true,
        "internalType": "address"
      }
    ],
    "anonymous": false
  },
  {
    "type": "event",
    "name": "SlabBurned",
    "inputs": [
      {
        "name": "tokenId",
        "type": "uint256",
        "indexed": true,
        "internalType": "uint256"
      }
    ],
    "anonymous": false
  },
  {
    "type": "event",
    "name": "SlabMinted",
    "inputs": [
      {
        "name": "tokenId",
        "type": "uint256",
        "indexed": true,
        "internalType": "uint256"
      },
      {
        "name": "cardInstanceHash",
        "type": "bytes32",
        "indexed": true,
        "internalType": "bytes32"
      },
      {
        "name": "vaultId",
        "type": "string",
        "indexed": false,
        "internalType": "string"
      },
      {
        "name": "gradingId",
        "type": "string",
        "indexed": false,
        "internalType": "string"
      },
      {
        "name": "walrusSha256",
        "type": "bytes32",
        "indexed": false,
        "internalType": "bytes32"
      }
    ],
    "anonymous": false
  },
  {
    "type": "event",
    "name": "SlabWithdrawn",
    "inputs": [
      {
        "name": "tokenId",
        "type": "uint256",
        "indexed": true,
        "internalType": "uint256"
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
    "name": "TokenURIUpdated",
    "inputs": [
      {
        "name": "tokenId",
        "type": "uint256",
        "indexed": true,
        "internalType": "uint256"
      },
      {
        "name": "uri",
        "type": "string",
        "indexed": false,
        "internalType": "string"
      }
    ],
    "anonymous": false
  },
  {
    "type": "event",
    "name": "Transfer",
    "inputs": [
      {
        "name": "from",
        "type": "address",
        "indexed": true,
        "internalType": "address"
      },
      {
        "name": "to",
        "type": "address",
        "indexed": true,
        "internalType": "address"
      },
      {
        "name": "tokenId",
        "type": "uint256",
        "indexed": true,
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
    "type": "event",
    "name": "VaultCustodianTransferCanceled",
    "inputs": [
      {
        "name": "currentCustodian",
        "type": "address",
        "indexed": true,
        "internalType": "address"
      },
      {
        "name": "canceledCustodian",
        "type": "address",
        "indexed": true,
        "internalType": "address"
      }
    ],
    "anonymous": false
  },
  {
    "type": "event",
    "name": "VaultCustodianTransferStarted",
    "inputs": [
      {
        "name": "currentCustodian",
        "type": "address",
        "indexed": true,
        "internalType": "address"
      },
      {
        "name": "pendingCustodian",
        "type": "address",
        "indexed": true,
        "internalType": "address"
      }
    ],
    "anonymous": false
  },
  {
    "type": "event",
    "name": "VaultCustodianUpdated",
    "inputs": [
      {
        "name": "previousCustodian",
        "type": "address",
        "indexed": true,
        "internalType": "address"
      },
      {
        "name": "newCustodian",
        "type": "address",
        "indexed": true,
        "internalType": "address"
      }
    ],
    "anonymous": false
  },
  {
    "type": "error",
    "name": "ApprovalToOwner",
    "inputs": [
      {
        "name": "owner",
        "type": "address",
        "internalType": "address"
      }
    ]
  },
  {
    "type": "error",
    "name": "CardInstanceBurned",
    "inputs": [
      {
        "name": "tokenId",
        "type": "uint256",
        "internalType": "uint256"
      }
    ]
  },
  {
    "type": "error",
    "name": "CustodianMismatch",
    "inputs": [
      {
        "name": "supplied",
        "type": "address",
        "internalType": "address"
      },
      {
        "name": "expected",
        "type": "address",
        "internalType": "address"
      }
    ]
  },
  {
    "type": "error",
    "name": "CustodianUnchanged",
    "inputs": []
  },
  {
    "type": "error",
    "name": "ERC721IncorrectOwner",
    "inputs": [
      {
        "name": "sender",
        "type": "address",
        "internalType": "address"
      },
      {
        "name": "tokenId",
        "type": "uint256",
        "internalType": "uint256"
      },
      {
        "name": "owner",
        "type": "address",
        "internalType": "address"
      }
    ]
  },
  {
    "type": "error",
    "name": "ERC721InsufficientApproval",
    "inputs": [
      {
        "name": "caller",
        "type": "address",
        "internalType": "address"
      },
      {
        "name": "tokenId",
        "type": "uint256",
        "internalType": "uint256"
      }
    ]
  },
  {
    "type": "error",
    "name": "ERC721InvalidOperator",
    "inputs": [
      {
        "name": "operator",
        "type": "address",
        "internalType": "address"
      }
    ]
  },
  {
    "type": "error",
    "name": "ERC721InvalidOwner",
    "inputs": [
      {
        "name": "owner",
        "type": "address",
        "internalType": "address"
      }
    ]
  },
  {
    "type": "error",
    "name": "ERC721InvalidReceiver",
    "inputs": [
      {
        "name": "receiver",
        "type": "address",
        "internalType": "address"
      }
    ]
  },
  {
    "type": "error",
    "name": "ERC721NonexistentToken",
    "inputs": [
      {
        "name": "tokenId",
        "type": "uint256",
        "internalType": "uint256"
      }
    ]
  },
  {
    "type": "error",
    "name": "EmptyCardInstanceId",
    "inputs": []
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
    "name": "InvalidCustodian",
    "inputs": []
  },
  {
    "type": "error",
    "name": "InvalidWithdrawalRecipient",
    "inputs": [
      {
        "name": "recipient",
        "type": "address",
        "internalType": "address"
      }
    ]
  },
  {
    "type": "error",
    "name": "NotAuthorizedPauser",
    "inputs": [
      {
        "name": "caller",
        "type": "address",
        "internalType": "address"
      }
    ]
  },
  {
    "type": "error",
    "name": "NotPendingVaultCustodian",
    "inputs": [
      {
        "name": "caller",
        "type": "address",
        "internalType": "address"
      }
    ]
  },
  {
    "type": "error",
    "name": "NotVaultCustodian",
    "inputs": [
      {
        "name": "caller",
        "type": "address",
        "internalType": "address"
      }
    ]
  },
  {
    "type": "error",
    "name": "RecipientIsContract",
    "inputs": [
      {
        "name": "recipient",
        "type": "address",
        "internalType": "address"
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
    "name": "TokenNotInVaultCustody",
    "inputs": [
      {
        "name": "tokenId",
        "type": "uint256",
        "internalType": "uint256"
      }
    ]
  }
] as const;

export const SEALPACK_SLAB_BYTECODE = "0x60c0604052601560809081527f5365616c5061636b2047726164656420536c616273000000000000000000000060a05260019061003c90826101d9565b5060408051808201909152600681526529a829a620a160d11b602082015260029061006790826101d9565b50348015610073575f5ffd5b506040516127d63803806127d6833981016040819052610092916102ae565b60017f9b779b17422d0df92223018b32b4d1fa46e071723d6817e2486d003becc55f00556001600160a01b0381166100dd5760405163a28b124760e01b815260040160405180910390fd5b600480546001600160a01b0319166001600160a01b038316179055600361010483826101d9565b506040516001600160a01b038216905f907f7327a573b53c8ded9044e635cd860046c56d787262597d01fff835afb0edfd31908290a3505061036f565b634e487b7160e01b5f52604160045260245ffd5b600181811c9082168061016957607f821691505b60208210810361018757634e487b7160e01b5f52602260045260245ffd5b50919050565b601f8211156101d457805f5260205f20601f840160051c810160208510156101b25750805b601f840160051c820191505b818110156101d1575f81556001016101be565b50505b505050565b81516001600160401b038111156101f2576101f2610141565b610206816102008454610155565b8461018d565b6020601f821160018114610238575f83156102215750848201515b5f19600385901b1c1916600184901b1784556101d1565b5f84815260208120601f198516915b828110156102675787850151825560209485019460019092019101610247565b508482101561028457868401515f19600387901b60f8161c191681555b50505050600190811b01905550565b80516001600160a01b03811681146102a9575f5ffd5b919050565b5f5f604083850312156102bf575f5ffd5b82516001600160401b038111156102d4575f5ffd5b8301601f810185136102e4575f5ffd5b80516001600160401b038111156102fd576102fd610141565b604051601f8201601f19908116603f011681016001600160401b038111828210171561032b5761032b610141565b604052818152828201602001871015610342575f5ffd5b8160208401602083015e5f6020838301015280945050505061036660208401610293565b90509250929050565b61245a8061037c5f395ff3fe608060405234801561000f575f5ffd5b50600436106101f2575f3560e01c80636352211e116101145780639fd0506d116100a9578063ca85b0e611610079578063ca85b0e614610427578063e7364a3c1461043a578063e985e9c514610442578063f0dba0f014610455578063fc2b99561461045d575f5ffd5b80639fd0506d146103db578063a22cb465146103ee578063b88d4fde14610401578063c87b56dd14610414575f5ffd5b80638456cb59116100e45780638456cb59146103a557806385f6d23a146103ad57806395d89b41146103c057806399b40ba9146103c8575f5ffd5b80636352211e1461036e5780636c0360eb1461038157806370a082311461038957806375794a3c1461039c575f5ffd5b80632d3e738e1161018a57806342842e0e1161015a57806342842e0e1461031a57806355f804b31461032d5780635982c199146103405780635c975abb14610364575f5ffd5b80632d3e738e146102d95780632d88af4a146102ec57806331907420146102ff5780633f4ba83a14610312575f5ffd5b8063162094c4116101c5578063162094c41461027357806319918f3e146102865780631b1e15fa1461029957806323b872dd146102c6575f5ffd5b806301ffc9a7146101f657806306fdde031461021e578063081812fc14610233578063095ea7b31461025e575b5f5ffd5b610209610204366004611ba4565b610470565b60405190151581526020015b60405180910390f35b6102266104dc565b6040516102159190611bf4565b610246610241366004611c06565b61056c565b6040516001600160a01b039091168152602001610215565b61027161026c366004611c33565b610592565b005b610271610281366004611c9f565b610682565b600654610246906001600160a01b031681565b6102b86102a7366004611c06565b600e6020525f908152604090205481565b604051908152602001610215565b6102716102d4366004611ce6565b610744565b6102716102e7366004611c06565b6107aa565b6102716102fa366004611d20565b61092e565b61027161030d366004611d39565b6109ac565b610271610a2c565b610271610328366004611ce6565b610a63565b61027161033b366004611d63565b610a8d565b61035361034e366004611c06565b610b4b565b604051610215959493929190611da1565b5f5460ff16610209565b61024661037c366004611c06565b610c88565b610226610cc5565b6102b8610397366004611d20565b610cd4565b6102b860055481565b610271610d22565b6102716103bb366004611d20565b610d70565b610226610e44565b600454610246906001600160a01b031681565b600754610246906001600160a01b031681565b6102716103fc366004611de6565b610e53565b61027161040f366004611e33565b610ef2565b610226610422366004611c06565b610f2a565b6102b8610435366004611f0d565b611039565b610271611373565b610209610450366004611ff3565b6113f0565b61027161141d565b61027161046b366004611d39565b6114a4565b5f6301ffc9a760e01b6001600160e01b0319831614806104a057506380ac58cd60e01b6001600160e01b03198316145b806104bb5750635b5e139f60e01b6001600160e01b03198316145b806104d65750632483248360e11b6001600160e01b03198316145b92915050565b6060600180546104eb9061201b565b80601f01602080910402602001604051908101604052809291908181526020018280546105179061201b565b80156105625780601f1061053957610100808354040283529160200191610562565b820191905f5260205f20905b81548152906001019060200180831161054557829003601f168201915b5050505050905090565b5f61057682610c88565b50505f908152600a60205260409020546001600160a01b031690565b5f61059c82610c88565b9050806001600160a01b0316836001600160a01b0316036105e05760405163b8c748d160e01b81526001600160a01b03821660048201526024015b60405180910390fd5b336001600160a01b0382161480159061060057506105fe81336113f0565b155b156106275760405163177e802f60e01b8152336004820152602481018390526044016105d7565b5f828152600a602052604080822080546001600160a01b0319166001600160a01b0387811691821790925591518593918516917f8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b92591a4505050565b6004546001600160a01b031633146106af5760405163eeddc95560e01b81523360048201526024016105d7565b6106b883610c88565b505f838152600c602052604090206106d1828483612097565b50827f931f495b9a8e5d8e61946ea5d61e021f636cfe213a801f97589c18c152e408bd8383604051610704929190612178565b60405180910390a26040518381527ff8e1a15aba9398e019f0b49df1a4fde98ee17ae345cb5f6b5e2c27f5033e8ce79060200160405180910390a1505050565b61074c61151f565b610754611542565b61075e338261155d565b6107845760405163177e802f60e01b8152336004820152602481018290526044016105d7565b61078f8383836115ce565b6107a560015f5160206124055f395f51905f5255565b505050565b6004546001600160a01b031633146107d75760405163eeddc95560e01b81523360048201526024016105d7565b6107df61151f565b6107e7611542565b5f6107f182610c88565b6004549091506001600160a01b0380831691161461082557604051630b57468360e11b8152600481018390526024016105d7565b5f828152600a6020908152604080832080546001600160a01b03191690556001600160a01b03841683526009909152812080546001929061086790849061219f565b90915550505f82815260086020908152604080832080546001600160a01b0319169055600c909152812061089a91611b45565b5f828152600d6020526040808220600401805460ff19166001179055518391906001600160a01b038416907fddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef908390a460405182907f912086fe9154cb02b5745ffc84c19416932f55bb25c804b00baead43eb653c97905f90a25061092b60015f5160206124055f395f51905f5255565b50565b6004546001600160a01b0316331461095b5760405163eeddc95560e01b81523360048201526024016105d7565b600780546001600160a01b038381166001600160a01b0319831681179093556040519116919082907f1ff153f4b082245afbf3211a8d2d207da4c5df490e965f9a9ad141b0cd001dda905f90a35050565b6004546001600160a01b031633146109d95760405163eeddc95560e01b81523360048201526024016105d7565b6109e161151f565b6109e9611542565b5f6109f4838361173d565b9050610a113382848660405180602001604052805f8152506117fb565b50610a2860015f5160206124055f395f51905f5255565b5050565b6004546001600160a01b03163314610a595760405163eeddc95560e01b81523360048201526024016105d7565b610a61611923565b565b610a6b61151f565b610a73611542565b61078f83838360405180602001604052805f815250611974565b6004546001600160a01b03163314610aba5760405163eeddc95560e01b81523360048201526024016105d7565b6003610ac7828483612097565b507f6741b2fc379fad678116fe3d4d4b9a1a184ab53ba36b86ad0fa66340b1ab41ad8282604051610af9929190612178565b60405180910390a160055415610a2857600554604080516001815260208101929092527f6bd5c950a8d8df17f772f5af37cb3655737899cbf903264b9795592da439661c910160405180910390a15050565b600d6020525f908152604090208054600182015460028301805492939192610b729061201b565b80601f0160208091040260200160405190810160405280929190818152602001828054610b9e9061201b565b8015610be95780601f10610bc057610100808354040283529160200191610be9565b820191905f5260205f20905b815481529060010190602001808311610bcc57829003601f168201915b505050505090806003018054610bfe9061201b565b80601f0160208091040260200160405190810160405280929190818152602001828054610c2a9061201b565b8015610c755780601f10610c4c57610100808354040283529160200191610c75565b820191905f5260205f20905b815481529060010190602001808311610c5857829003601f168201915b5050506004909301549192505060ff1685565b5f818152600860205260409020546001600160a01b031680610cc057604051637e27328960e01b8152600481018390526024016105d7565b919050565b6060600380546104eb9061201b565b5f6001600160a01b038216610d07576040516322718ad960e21b81526001600160a01b03831660048201526024016105d7565b506001600160a01b03165f9081526009602052604090205490565b6004546001600160a01b03163314801590610d4857506007546001600160a01b03163314155b15610d685760405163163fec9560e01b81523360048201526024016105d7565b610a616119bc565b6004546001600160a01b03163314610d9d5760405163eeddc95560e01b81523360048201526024016105d7565b6001600160a01b038116610dc45760405163a28b124760e01b815260040160405180910390fd5b6004546001600160a01b0390811690821603610df35760405163d51ee92960e01b815260040160405180910390fd5b600680546001600160a01b0319166001600160a01b03838116918217909255600454604051919216907f7439a8a68aa7f15418c2a5228c7a9c80d5b5bc5f99c17c1e527fd35ab5f18a1b905f90a350565b6060600280546104eb9061201b565b336001600160a01b03831603610e8757604051630b61174360e31b81526001600160a01b03831660048201526024016105d7565b335f818152600b602090815260408083206001600160a01b03871680855290835292819020805460ff191686151590811790915590519081529192917f17307eab39ab6107e8899845ad3d59bd9653f200f220920489ca2b5937696c31910160405180910390a35050565b610efa61151f565b610f02611542565b610f0e84848484611974565b610f2460015f5160206124055f395f51905f5255565b50505050565b6060610f3582610c88565b505f828152600c602052604081208054610f4e9061201b565b80601f0160208091040260200160405190810160405280929190818152602001828054610f7a9061201b565b8015610fc55780601f10610f9c57610100808354040283529160200191610fc5565b820191905f5260205f20905b815481529060010190602001808311610fa857829003601f168201915b505050505090505f81511115610fdb5792915050565b5f60038054610fe99061201b565b90501115611024576003610ffc846119f8565b60405160200161100d9291906121b2565b604051602081830303815290604052915050919050565b505060408051602081019091525f8152919050565b6004545f906001600160a01b031633146110685760405163eeddc95560e01b81523360048201526024016105d7565b61107061151f565b611078611542565b6004546001600160a01b038c81169116146110bf57600480546040516375a7e99960e01b81526001600160a01b03808f1693820193909352911660248201526044016105d7565b5f8990036110e057604051632162386b60e01b815260040160405180910390fd5b5f8a8a6040516110f1929190612232565b60408051918290039091205f818152600e60205291909120549091508015611151575f818152600d602052604090206004015460ff1615611148576040516334489e2b60e21b8152600481018290526024016105d7565b915061134f9050565b60055f815461115f90612241565b91829055506001600160a01b038e165f9081526009602052604081208054929550600192909190611191908490612259565b90915550505f83815260086020526040902080546001600160a01b0319166001600160a01b038f1617905583156111dc575f838152600c602052604090206111da858783612097565b505b5f828152600e6020908152604091829020859055815160a0810183528481528082018990528251601f8d0183900483028101830184528c815290928301918d908d90819084018382808284375f92019190915250505090825250604080516020601f8c018190048102820181019092528a815291810191908b908b90819084018382808284375f9201829052509385525050506020918201819052858152600d82526040908190208351815591830151600183015582015160028201906112a3908261226c565b50606082015160038201906112b8908261226c565b50608091909101516004909101805460ff191691151591909117905560405183906001600160a01b038f16905f907fddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef908290a481837fa728ee74d4e34870115381a5afc106c45afdcb2486d07a59d325dbbb3fa97d358c8c8c8c8c604051611344959493929190612326565b60405180910390a350505b61136560015f5160206124055f395f51905f5255565b9a9950505050505050505050565b6004546001600160a01b031633146113a05760405163eeddc95560e01b81523360048201526024016105d7565b600680546001600160a01b031981169091556004546040516001600160a01b0392831692839216907f5151ee119ce9670c835380caf12c9c53db9a61019594f8320723250c450d5b4e905f90a350565b6001600160a01b039182165f908152600b6020908152604080832093909416825291909152205460ff1690565b6006546001600160a01b0316331461144a5760405163be6a326360e01b81523360048201526024016105d7565b600480546001600160a01b0319808216339081179093556006805490911690556040516001600160a01b03909116919082907f7327a573b53c8ded9044e635cd860046c56d787262597d01fff835afb0edfd31905f90a350565b6004546001600160a01b031633146114d15760405163eeddc95560e01b81523360048201526024016105d7565b6114d961151f565b6114e1611542565b6001600160a01b0381163b156115155760405163c6cfe83560e01b81526001600160a01b03821660048201526024016105d7565b610a11828261173d565b5f5460ff1615610a615760405163d93c066560e01b815260040160405180910390fd5b61154a611af4565b60025f5160206124055f395f51905f5255565b5f5f61156883610c88565b90506001600160a01b038416158015906115c65750806001600160a01b0316846001600160a01b031614806115b65750836001600160a01b03166115ab8461056c565b6001600160a01b0316145b806115c657506115c681856113f0565b949350505050565b5f6115d882610c88565b9050836001600160a01b0316816001600160a01b031614611626576040516364283d7b60e01b81526001600160a01b03808616600483015260248201849052821660448201526064016105d7565b6001600160a01b038316158061164457506001600160a01b03831630145b1561166d57604051633250574960e11b81526001600160a01b03841660048201526024016105d7565b5f828152600a6020908152604080832080546001600160a01b03191690556001600160a01b0387168352600990915281208054600192906116af90849061219f565b90915550506001600160a01b0383165f9081526009602052604081208054600192906116dc908490612259565b90915550505f8281526008602052604080822080546001600160a01b0319166001600160a01b0387811691821790925591518593918816917fddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef91a450505050565b6004546001600160a01b039081169082168190036117785760405162ced71160e61b81526001600160a01b03831660048201526024016105d7565b806001600160a01b031661178b84610c88565b6001600160a01b0316146117b557604051630b57468360e11b8152600481018490526024016105d7565b6117c08183856115ce565b6040516001600160a01b0383169084907f8fe7e4691e790485e55ae3b53a67c308611e699d37b9603f24d69824cc7a432b905f90a392915050565b6001600160a01b0383163b1561191c57604051630a85bd0160e11b81526001600160a01b0384169063150b7a029061183d90889088908790879060040161235f565b6020604051808303815f875af1925050508015611877575060408051601f3d908101601f191682019092526118749181019061239b565b60015b6118de573d8080156118a4576040519150601f19603f3d011682016040523d82523d5f602084013e6118a9565b606091505b5080515f036118d657604051633250574960e11b81526001600160a01b03851660048201526024016105d7565b805160208201fd5b6001600160e01b03198116630a85bd0160e11b1461191a57604051633250574960e11b81526001600160a01b03851660048201526024016105d7565b505b5050505050565b61192b611b23565b5f805460ff191690557f5db9ee0a495bf2e6ff9c91a7834c1ba4fdd244a5e8aa4e537bd38aeae4b073aa335b6040516001600160a01b03909116815260200160405180910390a1565b61197e338361155d565b6119a45760405163177e802f60e01b8152336004820152602481018390526044016105d7565b6119af8484846115ce565b610f2433858585856117fb565b6119c461151f565b5f805460ff191660011790557f62e78cea01bee320cd4e420270b5ea74000d11b0c9f74754ebdbfc544b05a2586119573390565b6060815f03611a1e5750506040805180820190915260018152600360fc1b602082015290565b815f5b8115611a475780611a3181612241565b9150611a409050600a836123ca565b9150611a21565b5f816001600160401b03811115611a6057611a60611e1f565b6040519080825280601f01601f191660200182016040528015611a8a576020820181803683370190505b5090505b84156115c657611a9f60018361219f565b9150611aac600a866123dd565b611ab7906030612259565b60f81b818381518110611acc57611acc6123f0565b60200101906001600160f81b03191690815f1a905350611aed600a866123ca565b9450611a8e565b5f5160206124055f395f51905f5254600203610a6157604051633ee5aeb560e01b815260040160405180910390fd5b5f5460ff16610a6157604051638dfc202b60e01b815260040160405180910390fd5b508054611b519061201b565b5f825580601f10611b60575050565b601f0160209004905f5260205f209081019061092b91905b80821115611b8b575f8155600101611b78565b5090565b6001600160e01b03198116811461092b575f5ffd5b5f60208284031215611bb4575f5ffd5b8135611bbf81611b8f565b9392505050565b5f81518084528060208401602086015e5f602082860101526020601f19601f83011685010191505092915050565b602081525f611bbf6020830184611bc6565b5f60208284031215611c16575f5ffd5b5035919050565b80356001600160a01b0381168114610cc0575f5ffd5b5f5f60408385031215611c44575f5ffd5b611c4d83611c1d565b946020939093013593505050565b5f5f83601f840112611c6b575f5ffd5b5081356001600160401b03811115611c81575f5ffd5b602083019150836020828501011115611c98575f5ffd5b9250929050565b5f5f5f60408486031215611cb1575f5ffd5b8335925060208401356001600160401b03811115611ccd575f5ffd5b611cd986828701611c5b565b9497909650939450505050565b5f5f5f60608486031215611cf8575f5ffd5b611d0184611c1d565b9250611d0f60208501611c1d565b929592945050506040919091013590565b5f60208284031215611d30575f5ffd5b611bbf82611c1d565b5f5f60408385031215611d4a575f5ffd5b82359150611d5a60208401611c1d565b90509250929050565b5f5f60208385031215611d74575f5ffd5b82356001600160401b03811115611d89575f5ffd5b611d9585828601611c5b565b90969095509350505050565b85815284602082015260a060408201525f611dbf60a0830186611bc6565b8281036060840152611dd18186611bc6565b91505082151560808301529695505050505050565b5f5f60408385031215611df7575f5ffd5b611e0083611c1d565b915060208301358015158114611e14575f5ffd5b809150509250929050565b634e487b7160e01b5f52604160045260245ffd5b5f5f5f5f60808587031215611e46575f5ffd5b611e4f85611c1d565b9350611e5d60208601611c1d565b92506040850135915060608501356001600160401b03811115611e7e575f5ffd5b8501601f81018713611e8e575f5ffd5b80356001600160401b03811115611ea757611ea7611e1f565b604051601f8201601f19908116603f011681016001600160401b0381118282101715611ed557611ed5611e1f565b604052818152828201602001891015611eec575f5ffd5b816020840160208301375f6020838301015280935050505092959194509250565b5f5f5f5f5f5f5f5f5f5f60c08b8d031215611f26575f5ffd5b611f2f8b611c1d565b995060208b01356001600160401b03811115611f49575f5ffd5b611f558d828e01611c5b565b909a5098505060408b01356001600160401b03811115611f73575f5ffd5b611f7f8d828e01611c5b565b90985096505060608b01356001600160401b03811115611f9d575f5ffd5b611fa98d828e01611c5b565b90965094505060808b0135925060a08b01356001600160401b03811115611fce575f5ffd5b611fda8d828e01611c5b565b915080935050809150509295989b9194979a5092959850565b5f5f60408385031215612004575f5ffd5b61200d83611c1d565b9150611d5a60208401611c1d565b600181811c9082168061202f57607f821691505b60208210810361204d57634e487b7160e01b5f52602260045260245ffd5b50919050565b601f8211156107a557805f5260205f20601f840160051c810160208510156120785750805b601f840160051c820191505b8181101561191c575f8155600101612084565b6001600160401b038311156120ae576120ae611e1f565b6120c2836120bc835461201b565b83612053565b5f601f8411600181146120f3575f85156120dc5750838201355b5f19600387901b1c1916600186901b17835561191c565b5f83815260208120601f198716915b828110156121225786850135825560209485019460019092019101612102565b508682101561213e575f1960f88860031b161c19848701351681555b505060018560011b0183555050505050565b81835281816020850137505f828201602090810191909152601f909101601f19169091010190565b602081525f6115c6602083018486612150565b634e487b7160e01b5f52601160045260245ffd5b818103818111156104d6576104d661218b565b5f5f84546121bf8161201b565b6001821680156121d657600181146121eb57612218565b60ff1983168652811515820286019350612218565b875f5260205f205f5b83811015612210578154888201526001909101906020016121f4565b505081860193505b50505083518060208601835e5f9101908152949350505050565b818382375f9101908152919050565b5f600182016122525761225261218b565b5060010190565b808201808211156104d6576104d661218b565b81516001600160401b0381111561228557612285611e1f565b61229981612293845461201b565b84612053565b6020601f8211600181146122cb575f83156122b45750848201515b5f19600385901b1c1916600184901b17845561191c565b5f84815260208120601f198516915b828110156122fa57878501518255602094850194600190920191016122da565b508482101561231757868401515f19600387901b60f8161c191681555b50505050600190811b01905550565b606081525f612339606083018789612150565b828103602084015261234c818688612150565b9150508260408301529695505050505050565b6001600160a01b03858116825284166020820152604081018390526080606082018190525f9061239190830184611bc6565b9695505050505050565b5f602082840312156123ab575f5ffd5b8151611bbf81611b8f565b634e487b7160e01b5f52601260045260245ffd5b5f826123d8576123d86123b6565b500490565b5f826123eb576123eb6123b6565b500690565b634e487b7160e01b5f52603260045260245ffdfe9b779b17422d0df92223018b32b4d1fa46e071723d6817e2486d003becc55f00a264697066735822122037f32ef30b042d8cfa1509e198c962da47918289d24e29f254bea52f4a3e7dfb64736f6c634300081c0033" as const;
