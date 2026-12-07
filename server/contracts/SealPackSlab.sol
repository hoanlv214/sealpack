// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IERC721Receiver {
    function onERC721Received(
        address operator,
        address from,
        uint256 tokenId,
        bytes calldata data
    ) external returns (bytes4);
}

/**
 * @title SealPackSlab
 * @notice Graded Physical/Vaulted Collectible Slab ERC-721 on Arc Testnet.
 *         Supports Method B (Custodial Mint-on-Reveal) with idempotent
 *         cardInstanceId provenance tracking, Walrus SHA-256 anchoring,
 *         Vault-to-Wallet withdrawal, and buyback reclamation burning.
 */
contract SealPackSlab {
    string private _name = "SealPack Graded Slabs";
    string private _symbol = "SPSLAB";
    string private _baseURI;

    address public vaultCustodian;
    uint256 public nextTokenId;

    struct SlabProvenance {
        bytes32 cardInstanceHash;
        bytes32 walrusSealSha256;
        string vaultId;
        string gradingId;
        bool burned;
    }

    mapping(uint256 => address) private _owners;
    mapping(address => uint256) private _balances;
    mapping(uint256 => address) private _tokenApprovals;
    mapping(address => mapping(address => bool)) private _operatorApprovals;
    mapping(uint256 => string) private _tokenURIs;

    mapping(uint256 => SlabProvenance) public slabProvenance;
    mapping(bytes32 => uint256) public tokenByCardHash;

    event Transfer(address indexed from, address indexed to, uint256 indexed tokenId);
    event Approval(address indexed owner, address indexed approved, uint256 indexed tokenId);
    event ApprovalForAll(address indexed owner, address indexed operator, bool approved);
    event VaultCustodianUpdated(address indexed previousCustodian, address indexed newCustodian);
    event SlabMinted(
        uint256 indexed tokenId,
        bytes32 indexed cardInstanceHash,
        string vaultId,
        string gradingId,
        bytes32 walrusSha256
    );
    event SlabWithdrawn(uint256 indexed tokenId, address indexed recipient);
    event SlabBurned(uint256 indexed tokenId);

    modifier onlyVault() {
        require(msg.sender == vaultCustodian, "SealPackSlab: caller is not vaultCustodian");
        _;
    }

    constructor(string memory initialBaseURI) {
        vaultCustodian = msg.sender;
        _baseURI = initialBaseURI;
        emit VaultCustodianUpdated(address(0), msg.sender);
    }

    function supportsInterface(bytes4 interfaceId) external pure returns (bool) {
        return
            interfaceId == 0x01ffc9a7 || // ERC-165
            interfaceId == 0x80ac58cd || // ERC-721
            interfaceId == 0x5b5e139f;   // ERC-721Metadata
    }

    function name() external view returns (string memory) {
        return _name;
    }

    function symbol() external view returns (string memory) {
        return _symbol;
    }

    function baseURI() external view returns (string memory) {
        return _baseURI;
    }

    function setVaultCustodian(address newCustodian) external onlyVault {
        require(newCustodian != address(0), "SealPackSlab: zero custodian");
        emit VaultCustodianUpdated(vaultCustodian, newCustodian);
        vaultCustodian = newCustodian;
    }

    function setBaseURI(string calldata baseUri) external onlyVault {
        _baseURI = baseUri;
    }

    function setTokenURI(uint256 tokenId, string calldata uri) external onlyVault {
        require(_owners[tokenId] != address(0), "SealPackSlab: nonexistent token");
        _tokenURIs[tokenId] = uri;
    }

    function balanceOf(address owner) public view returns (uint256) {
        require(owner != address(0), "SealPackSlab: zero address");
        return _balances[owner];
    }

    function ownerOf(uint256 tokenId) public view returns (address) {
        address owner = _owners[tokenId];
        require(owner != address(0), "SealPackSlab: nonexistent token");
        return owner;
    }

    function tokenURI(uint256 tokenId) public view returns (string memory) {
        require(_owners[tokenId] != address(0), "SealPackSlab: nonexistent token");
        string memory specific = _tokenURIs[tokenId];
        if (bytes(specific).length > 0) {
            return specific;
        }
        if (bytes(_baseURI).length > 0) {
            return string(abi.encodePacked(_baseURI, _toString(tokenId)));
        }
        return "";
    }

    /**
     * @notice Mints a newly revealed graded slab into Vault Custody.
     *         Idempotent per cardInstanceId: if already minted, returns existing tokenId.
     */
    function mintVaulted(
        address custodian,
        string calldata cardInstanceId,
        string calldata vaultId,
        string calldata gradingId,
        bytes32 walrusSha256,
        string calldata uri
    ) external onlyVault returns (uint256 tokenId) {
        require(custodian != address(0), "SealPackSlab: zero custodian");
        require(bytes(cardInstanceId).length > 0, "SealPackSlab: empty cardInstanceId");

        bytes32 cardHash = keccak256(bytes(cardInstanceId));
        uint256 existingId = tokenByCardHash[cardHash];
        if (existingId != 0) {
            return existingId;
        }

        tokenId = ++nextTokenId;
        _balances[custodian] += 1;
        _owners[tokenId] = custodian;
        if (bytes(uri).length > 0) {
            _tokenURIs[tokenId] = uri;
        }

        tokenByCardHash[cardHash] = tokenId;
        slabProvenance[tokenId] = SlabProvenance({
            cardInstanceHash: cardHash,
            walrusSealSha256: walrusSha256,
            vaultId: vaultId,
            gradingId: gradingId,
            burned: false
        });

        emit Transfer(address(0), custodian, tokenId);
        emit SlabMinted(tokenId, cardHash, vaultId, gradingId, walrusSha256);
    }

    /**
     * @notice Transfers a vaulted slab out to a collector's external Arc wallet.
     */
    function withdrawToWallet(uint256 tokenId, address recipient) external onlyVault {
        require(recipient != address(0), "SealPackSlab: zero recipient");
        address currentOwner = _owners[tokenId];
        require(currentOwner == vaultCustodian, "SealPackSlab: token not in vault custody");

        delete _tokenApprovals[tokenId];
        _balances[currentOwner] -= 1;
        _balances[recipient] += 1;
        _owners[tokenId] = recipient;

        emit Transfer(currentOwner, recipient, tokenId);
        emit SlabWithdrawn(tokenId, recipient);
    }

    /**
     * @notice Burns a vaulted slab when reclaimed via Instant Buyback.
     */
    function burnVaulted(uint256 tokenId) external onlyVault {
        address currentOwner = _owners[tokenId];
        require(currentOwner == vaultCustodian, "SealPackSlab: token not in vault custody");

        delete _tokenApprovals[tokenId];
        _balances[currentOwner] -= 1;
        delete _owners[tokenId];
        slabProvenance[tokenId].burned = true;

        emit Transfer(currentOwner, address(0), tokenId);
        emit SlabBurned(tokenId);
    }

    function approve(address to, uint256 tokenId) external {
        address owner = ownerOf(tokenId);
        require(to != owner, "SealPackSlab: approval to owner");
        require(msg.sender == owner || isApprovedForAll(owner, msg.sender), "SealPackSlab: not authorized");
        _tokenApprovals[tokenId] = to;
        emit Approval(owner, to, tokenId);
    }

    function getApproved(uint256 tokenId) public view returns (address) {
        require(_owners[tokenId] != address(0), "SealPackSlab: nonexistent token");
        return _tokenApprovals[tokenId];
    }

    function setApprovalForAll(address operator, bool approved) external {
        require(operator != msg.sender, "SealPackSlab: approve to caller");
        _operatorApprovals[msg.sender][operator] = approved;
        emit ApprovalForAll(msg.sender, operator, approved);
    }

    function isApprovedForAll(address owner, address operator) public view returns (bool) {
        return _operatorApprovals[owner][operator];
    }

    function transferFrom(address from, address to, uint256 tokenId) public {
        require(_isApprovedOrOwner(msg.sender, tokenId), "SealPackSlab: not owner nor approved");
        _transfer(from, to, tokenId);
    }

    function safeTransferFrom(address from, address to, uint256 tokenId) external {
        safeTransferFrom(from, to, tokenId, "");
    }

    function safeTransferFrom(address from, address to, uint256 tokenId, bytes memory data) public {
        require(_isApprovedOrOwner(msg.sender, tokenId), "SealPackSlab: not owner nor approved");
        _transfer(from, to, tokenId);
        if (to.code.length > 0) {
            bytes4 retval = IERC721Receiver(to).onERC721Received(msg.sender, from, tokenId, data);
            require(retval == IERC721Receiver.onERC721Received.selector, "SealPackSlab: non ERC721Receiver");
        }
    }

    function _isApprovedOrOwner(address spender, uint256 tokenId) internal view returns (bool) {
        address owner = ownerOf(tokenId);
        return (spender == owner || getApproved(tokenId) == spender || isApprovedForAll(owner, spender));
    }

    function _transfer(address from, address to, uint256 tokenId) internal {
        require(ownerOf(tokenId) == from, "SealPackSlab: transfer from incorrect owner");
        require(to != address(0), "SealPackSlab: transfer to zero address");

        delete _tokenApprovals[tokenId];
        _balances[from] -= 1;
        _balances[to] += 1;
        _owners[tokenId] = to;

        emit Transfer(from, to, tokenId);
    }

    function _toString(uint256 value) internal pure returns (string memory) {
        if (value == 0) return "0";
        uint256 temp = value;
        uint256 digits;
        while (temp != 0) {
            digits++;
            temp /= 10;
        }
        bytes memory buffer = new bytes(digits);
        while (value != 0) {
            digits -= 1;
            buffer[digits] = bytes1(uint8(48 + uint256(value % 10)));
            value /= 10;
        }
        return string(buffer);
    }
}
