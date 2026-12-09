// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC721Receiver} from "@openzeppelin/contracts/token/ERC721/IERC721Receiver.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/**
 * @title SealPackSlab
 * @custom:upgrade-strategy Non-upgradeable. Immutable code, no proxy; a fix requires a new deployment and a planned migration.
 * @notice Graded Physical/Vaulted Collectible Slab ERC-721 on Arc Testnet.
 *         Supports Method B (Custodial Mint-on-Reveal), permanent card-instance
 *         provenance, Walrus SHA-256 anchoring, withdrawal, and buyback burning.
 * @dev The vault custodian is trusted to mint truthful physical-asset provenance,
 *      edit metadata for all live tokens, select the pauser, and withdraw or burn
 *      tokens it owns. It cannot seize tokens from other owners. Provenance is an
 *      on-chain assertion, not verification of custody or the off-chain asset.
 *      The optional pauser can pause but cannot unpause. Approvals and vault
 *      administration remain available while paused. Token movements share one
 *      reentrancy guard; receiver callbacks run only after all movement state and
 *      events have been updated. Minting into the trusted vault is not a safe mint.
 *      Custodian rotation changes authority, NOT token ownership: slabs held by
 *      the old custodian remain normal ERC-721 tokens and are NOT migrated. The
 *      old custodian must transfer them, or approve the new custodian to transfer
 *      them, before/after rotation. Approval alone does not enable withdrawal or
 *      burning: both require owner == vaultCustodian. A configured pauser persists
 *      across rotation until the current custodian changes or disables it.
 */
contract SealPackSlab is Pausable, ReentrancyGuard {
    /// @notice Collection display name.
    string private _name = "SealPack Graded Slabs";
    /// @notice Collection ticker symbol.
    string private _symbol = "SPSLAB";
    /// @notice Fallback URI prefix for tokens without a specific URI.
    string private _baseURI;

    /// @notice Current vault administrator; withdrawal and burn require this address to own the token.
    address public vaultCustodian;
    /// @notice Last minted id; first token id is 1. Burns never decrement this counter.
    uint256 public nextTokenId;
    /// @notice Proposed vault custodian, or zero if no transfer is pending.
    address public pendingVaultCustodian;
    /// @notice Optional pause-only account; zero disables this additional authority.
    address public pauser;

    /// @notice Permanent physical-card provenance, retained even after burning.
    struct SlabProvenance {
        /// @notice Keccak-256 hash of the original card instance identifier.
        bytes32 cardInstanceHash;
        /// @notice SHA-256 digest anchoring the Walrus seal data.
        bytes32 walrusSealSha256;
        /// @notice Vault identifier recorded at mint time.
        string vaultId;
        /// @notice Grading identifier recorded at mint time.
        string gradingId;
        /// @notice Whether the token was permanently burned and its card instance consumed.
        bool burned;
    }

    /// @notice Live token owners; zero denotes a nonexistent or burned token.
    mapping(uint256 => address) private _owners;
    /// @notice Number of live tokens held by each owner.
    mapping(address => uint256) private _balances;
    /// @notice Per-token approvals, cleared on transfer, withdrawal, and burn.
    mapping(uint256 => address) private _tokenApprovals;
    /// @notice Owner-to-operator blanket approvals, including approvals made while paused.
    mapping(address => mapping(address => bool)) private _operatorApprovals;
    /// @notice Specific token URIs, removed on burn.
    mapping(uint256 => string) private _tokenURIs;

    /// @notice Token provenance; all fields remain readable after burn, with burned=true.
    mapping(uint256 => SlabProvenance) public slabProvenance;
    /// @notice Permanent card hash to original token id mapping; burning never frees a card hash.
    mapping(bytes32 => uint256) public tokenByCardHash;

    /// @notice Emitted for minting, transfers, withdrawals, and burning.
    /// @param from Previous owner, or zero for minting.
    /// @param to New owner, or zero for burning.
    /// @param tokenId Affected token id.
    event Transfer(address indexed from, address indexed to, uint256 indexed tokenId);
    /// @notice Emitted when a token approval is explicitly set or cleared.
    /// @param owner Current token owner.
    /// @param approved Approved account, or zero to clear approval.
    /// @param tokenId Affected token id.
    event Approval(address indexed owner, address indexed approved, uint256 indexed tokenId);
    /// @notice Emitted when an owner changes an operator approval.
    /// @param owner Owner granting or revoking authority.
    /// @param operator Account whose authority changes.
    /// @param approved Whether the operator is approved.
    event ApprovalForAll(address indexed owner, address indexed operator, bool approved);
    /// @notice Emitted on initialization or acceptance of a custodian transfer; tokens are not migrated.
    /// @param previousCustodian Previous administrator, or zero on initialization.
    /// @param newCustodian New administrator.
    event VaultCustodianUpdated(address indexed previousCustodian, address indexed newCustodian);
    /// @notice Emitted when the current custodian proposes a successor; existing ownership is unchanged.
    /// @param currentCustodian Current administrator.
    /// @param pendingCustodian Proposed successor, who must accept.
    event VaultCustodianTransferStarted(address indexed currentCustodian, address indexed pendingCustodian);
    /// @notice Emitted when a pending custodian transfer is canceled.
    /// @param currentCustodian Administrator canceling the transfer.
    /// @param canceledCustodian Previously proposed successor, or zero if none was pending.
    event VaultCustodianTransferCanceled(address indexed currentCustodian, address indexed canceledCustodian);
    /// @notice Emitted when the optional pauser changes.
    /// @param previousPauser Previous pause-only account.
    /// @param newPauser New pause-only account, or zero to disable it.
    event PauserUpdated(address indexed previousPauser, address indexed newPauser);
    /// @notice Emitted only for a newly minted slab, never an idempotent replay.
    /// @param tokenId Newly minted token id.
    /// @param cardInstanceHash Hash of the unique card instance identifier.
    /// @param vaultId Original vault identifier.
    /// @param gradingId Original grading identifier.
    /// @param walrusSha256 SHA-256 digest of the Walrus seal data.
    event SlabMinted(
        uint256 indexed tokenId,
        bytes32 indexed cardInstanceHash,
        string vaultId,
        string gradingId,
        bytes32 walrusSha256
    );
    /// @notice Emitted when a slab leaves vault custody through either withdrawal method.
    /// @param tokenId Withdrawn token id.
    /// @param recipient New owner.
    event SlabWithdrawn(uint256 indexed tokenId, address indexed recipient);
    /// @notice Emitted when a vaulted slab is permanently burned.
    /// @param tokenId Burned token id, whose provenance remains readable.
    event SlabBurned(uint256 indexed tokenId);
    /// @notice Emitted whenever the fallback metadata prefix is set.
    /// @param uri New base URI.
    event BaseURIUpdated(string uri);
    /// @notice Emitted whenever a live token's specific URI is set.
    /// @param tokenId Token whose URI was set.
    /// @param uri New specific URI; empty selects the fallback.
    event TokenURIUpdated(uint256 indexed tokenId, string uri);
    /// @notice ERC-4906 notification that a token's metadata may have changed.
    /// @param _tokenId Affected token id; deliberately not indexed, matching IERC4906.
    event MetadataUpdate(uint256 _tokenId);
    /// @notice ERC-4906 notification that metadata in an inclusive id range may have changed.
    /// @param _fromTokenId First affected id; deliberately not indexed.
    /// @param _toTokenId Last affected id; range may include burned ids.
    event BatchMetadataUpdate(uint256 _fromTokenId, uint256 _toTokenId);

    /// @notice Caller is not the current vault custodian.
    /// @param caller Unauthorized caller.
    error NotVaultCustodian(address caller);
    /// @notice Caller is not the pending vault custodian.
    /// @param caller Unauthorized caller.
    error NotPendingVaultCustodian(address caller);
    /// @notice Caller has neither custodian nor pauser authority.
    /// @param caller Unauthorized caller.
    error NotAuthorizedPauser(address caller);
    /// @notice A custodian address must not be zero.
    error InvalidCustodian();
    /// @notice A proposed successor is already the current custodian.
    error CustodianUnchanged();
    /// @notice The requested mint recipient is not the current vault custodian.
    /// @param supplied Requested mint recipient.
    /// @param expected Current custodian.
    error CustodianMismatch(address supplied, address expected);
    /// @notice An empty card instance identifier cannot be minted.
    error EmptyCardInstanceId();
    /// @notice A consumed card instance cannot be replayed or reminted.
    /// @param tokenId Original, permanently burned token id.
    error CardInstanceBurned(uint256 tokenId);
    /// @notice No live token exists for the requested id.
    /// @param tokenId Nonexistent or burned token id.
    error ERC721NonexistentToken(uint256 tokenId);
    /// @notice Zero is not a valid balance-query owner.
    /// @param owner Invalid owner address.
    error ERC721InvalidOwner(address owner);
    /// @notice Recipient is zero, this contract, or an incompatible ERC-721 receiver.
    /// @param receiver Invalid recipient.
    error ERC721InvalidReceiver(address receiver);
    /// @notice The supplied transfer sender is not the actual owner.
    /// @param sender Supplied sender.
    /// @param tokenId Affected token id.
    /// @param owner Actual owner.
    error ERC721IncorrectOwner(address sender, uint256 tokenId, address owner);
    /// @notice Caller lacks token ownership or approval.
    /// @param caller Unauthorized caller.
    /// @param tokenId Affected token id.
    error ERC721InsufficientApproval(address caller, uint256 tokenId);
    /// @notice A token cannot be approved to its owner.
    /// @param owner Token owner incorrectly selected as the approved address.
    error ApprovalToOwner(address owner);
    /// @notice An account cannot approve itself as its own operator.
    /// @param operator Invalid operator.
    error ERC721InvalidOperator(address operator);
    /// @notice Withdrawal or burn requires actual ownership by the current custodian.
    /// @param tokenId Affected token id.
    error TokenNotInVaultCustody(uint256 tokenId);
    /// @notice A withdrawal cannot target the current custodian itself.
    /// @param recipient Invalid withdrawal recipient.
    error InvalidWithdrawalRecipient(address recipient);
    /// @notice A code-bearing recipient requires safeWithdrawToWallet instead of withdrawToWallet.
    /// @param recipient Contract recipient requiring an ERC-721 acceptance check.
    error RecipientIsContract(address recipient);

    /// @notice Restricts administration to the currently accepted vault custodian.
    modifier onlyVault() {
        if (msg.sender != vaultCustodian) revert NotVaultCustodian(msg.sender);
        _;
    }

    /// @notice Initializes the metadata prefix and explicit custodian independently of the deployer.
    /// @dev Suitable for CREATE2 factory deployment; msg.sender receives no implicit authority.
    /// @param initialBaseURI Initial fallback metadata prefix.
    /// @param initialCustodian Nonzero initial vault administrator and intended mint recipient.
    constructor(string memory initialBaseURI, address initialCustodian) {
        if (initialCustodian == address(0)) revert InvalidCustodian();
        vaultCustodian = initialCustodian;
        _baseURI = initialBaseURI;
        emit VaultCustodianUpdated(address(0), initialCustodian);
    }

    /// @notice Reports ERC-165, ERC-721, ERC-721Metadata, and ERC-4906 support.
    /// @param interfaceId Interface identifier to test.
    /// @return True if the interface is supported.
    function supportsInterface(bytes4 interfaceId) external pure returns (bool) {
        return
            interfaceId == 0x01ffc9a7 || // ERC-165
            interfaceId == 0x80ac58cd || // ERC-721
            interfaceId == 0x5b5e139f || // ERC-721Metadata
            interfaceId == 0x49064906;   // ERC-4906
    }

    /// @notice Returns the collection name.
    /// @return Collection display name.
    function name() external view returns (string memory) {
        return _name;
    }

    /// @notice Returns the collection symbol.
    /// @return Collection ticker symbol.
    function symbol() external view returns (string memory) {
        return _symbol;
    }

    /// @notice Returns the fallback metadata prefix.
    /// @return Current base URI.
    function baseURI() external view returns (string memory) {
        return _baseURI;
    }

    /// @notice Starts or replaces a two-step custodian transfer; only the proposed account can accept.
    /// @dev Does NOT migrate slabs. The old custodian must transfer its tokens or
    ///      approve the new custodian to transfer them, before/after rotation.
    ///      Withdraw/burn still require owner == vaultCustodian; approval is not enough.
    /// @param newCustodian Nonzero successor, different from the current custodian.
    function setVaultCustodian(address newCustodian) external onlyVault {
        if (newCustodian == address(0)) revert InvalidCustodian();
        if (newCustodian == vaultCustodian) revert CustodianUnchanged();
        pendingVaultCustodian = newCustodian;
        emit VaultCustodianTransferStarted(vaultCustodian, newCustodian);
    }

    /// @notice Accepts vault authority as the pending custodian and clears the pending transfer.
    /// @dev Ownership is NOT migrated. The old custodian must transfer slabs or
    ///      approve the new custodian to transfer them. Withdraw/burn require
    ///      actual ownership by the newly accepted vaultCustodian.
    function acceptVaultCustodian() external {
        if (msg.sender != pendingVaultCustodian) revert NotPendingVaultCustodian(msg.sender);
        address oldCustodian = vaultCustodian;
        vaultCustodian = msg.sender;
        delete pendingVaultCustodian;
        emit VaultCustodianUpdated(oldCustodian, msg.sender);
    }

    /// @notice Cancels any pending custodian transfer without changing ownership or authority.
    /// @dev Only the current custodian may cancel; canceling with no pending transfer is a no-op plus event.
    function cancelVaultCustodianTransfer() external onlyVault {
        address canceledCustodian = pendingVaultCustodian;
        delete pendingVaultCustodian;
        emit VaultCustodianTransferCanceled(vaultCustodian, canceledCustodian);
    }

    /// @notice Configures the optional pause-only authority, including while paused.
    /// @param newPauser New pauser, or zero to disable the additional authority.
    function setPauser(address newPauser) external onlyVault {
        address oldPauser = pauser;
        pauser = newPauser;
        emit PauserUpdated(oldPauser, newPauser);
    }

    /// @notice Pauses minting, transfers, withdrawals, and burning.
    /// @dev Callable by the custodian or configured pauser; approvals and administration remain enabled.
    function pause() external {
        if (msg.sender != vaultCustodian && msg.sender != pauser) revert NotAuthorizedPauser(msg.sender);
        _pause();
    }

    /// @notice Resumes token movements; only the current custodian can unpause.
    function unpause() external onlyVault {
        _unpause();
    }

    /// @notice Sets the fallback metadata prefix and notifies metadata indexers.
    /// @dev Emits a batch notification for ids 1 through the last minted id if any exist,
    ///      including burned ids and tokens with specific URIs; no range is emitted before the first mint.
    /// @param baseUri New base URI.
    function setBaseURI(string calldata baseUri) external onlyVault {
        _baseURI = baseUri;
        emit BaseURIUpdated(baseUri);
        if (nextTokenId != 0) emit BatchMetadataUpdate(1, nextTokenId);
    }

    /// @notice Sets a live token's specific URI and notifies metadata indexers.
    /// @param tokenId Live token id.
    /// @param uri New specific URI, or empty to use the base URI fallback.
    function setTokenURI(uint256 tokenId, string calldata uri) external onlyVault {
        ownerOf(tokenId);
        _tokenURIs[tokenId] = uri;
        emit TokenURIUpdated(tokenId, uri);
        emit MetadataUpdate(tokenId);
    }

    /// @notice Returns the number of live tokens owned by an account.
    /// @param owner Nonzero account to query.
    /// @return Number of owned tokens.
    function balanceOf(address owner) public view returns (uint256) {
        if (owner == address(0)) revert ERC721InvalidOwner(owner);
        return _balances[owner];
    }

    /// @notice Returns a live token's owner; reverts for nonexistent or burned tokens.
    /// @param tokenId Token to query.
    /// @return owner Current owner.
    function ownerOf(uint256 tokenId) public view returns (address owner) {
        owner = _owners[tokenId];
        if (owner == address(0)) revert ERC721NonexistentToken(tokenId);
    }

    /// @notice Returns a specific URI, otherwise base URI plus decimal id, otherwise empty.
    /// @param tokenId Live token to query.
    /// @return Resolved metadata URI.
    function tokenURI(uint256 tokenId) public view returns (string memory) {
        ownerOf(tokenId);
        string memory specific = _tokenURIs[tokenId];
        if (bytes(specific).length > 0) {
            return specific;
        }
        if (bytes(_baseURI).length > 0) {
            return string.concat(_baseURI, _toString(tokenId));
        }
        return "";
    }

    /// @notice Mints a new slab into current vault custody, or returns a live instance's existing id.
    /// @dev Live replay emits no events and changes no token/provenance state. Burned instances
    ///      revert permanently. Replay still requires the current custodian argument and an
    ///      unpaused contract. This trusted-vault mint does not call a receiver hook.
    /// @param custodian Must equal the currently accepted vaultCustodian.
    /// @param cardInstanceId Nonempty, unique physical-card instance identifier.
    /// @param vaultId Vault identifier recorded on first mint.
    /// @param gradingId Grading identifier recorded on first mint.
    /// @param walrusSha256 SHA-256 seal digest recorded on first mint.
    /// @param uri Specific metadata URI; empty uses the fallback.
    /// @return tokenId Newly minted id or existing live id.
    function mintVaulted(
        address custodian,
        string calldata cardInstanceId,
        string calldata vaultId,
        string calldata gradingId,
        bytes32 walrusSha256,
        string calldata uri
    ) external onlyVault whenNotPaused nonReentrant returns (uint256 tokenId) {
        if (custodian != vaultCustodian) revert CustodianMismatch(custodian, vaultCustodian);
        if (bytes(cardInstanceId).length == 0) revert EmptyCardInstanceId();

        bytes32 cardHash = keccak256(bytes(cardInstanceId));
        uint256 existingId = tokenByCardHash[cardHash];
        if (existingId != 0) {
            if (slabProvenance[existingId].burned) revert CardInstanceBurned(existingId);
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

    /// @notice Withdraws a slab to a code-free wallet; contracts must use safeWithdrawToWallet.
    /// @dev Requires actual ownership by the current custodian; an old custodian's approval
    ///      alone is insufficient after rotation. Code length cannot detect contracts under construction.
    /// @param tokenId Live token held by the current custodian.
    /// @param recipient Nonzero, code-free recipient other than this contract or the custodian.
    function withdrawToWallet(uint256 tokenId, address recipient) external onlyVault whenNotPaused nonReentrant {
        if (recipient.code.length > 0) revert RecipientIsContract(recipient);
        _withdraw(tokenId, recipient);
    }

    /// @notice Withdraws a vaulted slab and checks acceptance if the recipient has deployed code.
    /// @dev State updates and withdrawal events precede the receiver callback. Rejection reverts
    ///      the entire withdrawal. Callback operator is msg.sender and from is the owning custodian.
    ///      Requires owner == vaultCustodian, including after custodian rotation.
    /// @param tokenId Live token held by the current custodian.
    /// @param recipient Nonzero recipient other than this contract or the custodian.
    function safeWithdrawToWallet(uint256 tokenId, address recipient) external onlyVault whenNotPaused nonReentrant {
        address custodian = _withdraw(tokenId, recipient);
        _checkOnERC721Received(msg.sender, custodian, recipient, tokenId, "");
    }

    /// @notice Burns a vaulted slab reclaimed through buyback, permanently consuming its card instance.
    /// @dev Requires owner == vaultCustodian. Keeps provenance and hash lookup, marks burned=true,
    ///      and removes ownership, approval, and specific URI. Cannot burn an old custodian's slab
    ///      until ownership is transferred to the newly accepted custodian.
    /// @param tokenId Live token held by the current custodian.
    function burnVaulted(uint256 tokenId) external onlyVault whenNotPaused nonReentrant {
        address currentOwner = ownerOf(tokenId);
        if (currentOwner != vaultCustodian) revert TokenNotInVaultCustody(tokenId);

        delete _tokenApprovals[tokenId];
        _balances[currentOwner] -= 1;
        delete _owners[tokenId];
        delete _tokenURIs[tokenId];
        slabProvenance[tokenId].burned = true;

        emit Transfer(currentOwner, address(0), tokenId);
        emit SlabBurned(tokenId);
    }

    /// @notice Sets or clears a live token's approval, even while paused.
    /// @dev Only the owner or an approved-for-all operator may call; approval to owner reverts.
    /// @param to Approved account, or zero to clear.
    /// @param tokenId Live token id.
    function approve(address to, uint256 tokenId) external {
        address owner = ownerOf(tokenId);
        if (to == owner) revert ApprovalToOwner(owner);
        if (msg.sender != owner && !isApprovedForAll(owner, msg.sender)) {
            revert ERC721InsufficientApproval(msg.sender, tokenId);
        }
        _tokenApprovals[tokenId] = to;
        emit Approval(owner, to, tokenId);
    }

    /// @notice Returns a live token's approved account; nonexistent and burned ids revert.
    /// @param tokenId Live token id.
    /// @return Approved account, or zero if none.
    function getApproved(uint256 tokenId) public view returns (address) {
        ownerOf(tokenId);
        return _tokenApprovals[tokenId];
    }

    /// @notice Sets or revokes an operator approval, even while paused.
    /// @param operator Account other than the caller to authorize or revoke.
    /// @param approved Whether to authorize the operator.
    function setApprovalForAll(address operator, bool approved) external {
        if (operator == msg.sender) revert ERC721InvalidOperator(operator);
        _operatorApprovals[msg.sender][operator] = approved;
        emit ApprovalForAll(msg.sender, operator, approved);
    }

    /// @notice Reports an owner's blanket approval for an operator.
    /// @param owner Owner whose approval is queried.
    /// @param operator Operator to query.
    /// @return Whether the owner approved this operator for all tokens.
    function isApprovedForAll(address owner, address operator) public view returns (bool) {
        return _operatorApprovals[owner][operator];
    }

    /// @notice Transfers a live token without a receiver callback.
    /// @dev Requires owner or approval. Reverts while paused or during a guarded movement callback.
    /// @param from Current owner.
    /// @param to Nonzero recipient other than this contract; caller is responsible for receiver compatibility.
    /// @param tokenId Live token id.
    function transferFrom(address from, address to, uint256 tokenId) public whenNotPaused nonReentrant {
        if (!_isApprovedOrOwner(msg.sender, tokenId)) revert ERC721InsufficientApproval(msg.sender, tokenId);
        _transfer(from, to, tokenId);
    }

    /// @notice Safely transfers a token with empty receiver data.
    /// @dev Uses an internal helper rather than calling the other guarded overload.
    /// @param from Current owner.
    /// @param to Nonzero recipient other than this contract; contracts must accept ERC-721 tokens.
    /// @param tokenId Live token id.
    function safeTransferFrom(address from, address to, uint256 tokenId) external whenNotPaused nonReentrant {
        _safeTransfer(from, to, tokenId, "");
    }

    /// @notice Safely transfers a token with caller-supplied receiver data.
    /// @dev State updates precede the acceptance callback; rejection reverts the entire transfer.
    /// @param from Current owner.
    /// @param to Nonzero recipient other than this contract; contracts must accept ERC-721 tokens.
    /// @param tokenId Live token id.
    /// @param data Additional bytes passed unmodified to the receiver.
    function safeTransferFrom(address from, address to, uint256 tokenId, bytes memory data)
        public whenNotPaused nonReentrant
    {
        _safeTransfer(from, to, tokenId, data);
    }

    /// @notice Checks whether a spender may move a live token.
    /// @param spender Account whose authority is tested.
    /// @param tokenId Live token id; nonexistent and burned ids revert.
    /// @return Whether the spender owns the token or has token/operator approval.
    function _isApprovedOrOwner(address spender, uint256 tokenId) internal view returns (bool) {
        address owner = ownerOf(tokenId);
        // spender != 0 prevents the zero address matching an unset (zero) token approval
        return spender != address(0)
            && (spender == owner || getApproved(tokenId) == spender || isApprovedForAll(owner, spender));
    }

    /// @notice Updates ownership and balances and clears token approval before emitting Transfer.
    /// @dev Callers enforce authorization, pause state, and reentrancy protection.
    /// @param from Must match the live token's actual owner.
    /// @param to Nonzero recipient other than this contract.
    /// @param tokenId Live token id.
    function _transfer(address from, address to, uint256 tokenId) internal {
        address owner = ownerOf(tokenId);
        if (owner != from) revert ERC721IncorrectOwner(from, tokenId, owner);
        if (to == address(0) || to == address(this)) revert ERC721InvalidReceiver(to);

        delete _tokenApprovals[tokenId];
        _balances[from] -= 1;
        _balances[to] += 1;
        _owners[tokenId] = to;

        emit Transfer(from, to, tokenId);
    }

    /// @notice Shared safe-transfer implementation for the independently guarded overloads.
    /// @param from Current owner.
    /// @param to Intended recipient.
    /// @param tokenId Live token id.
    /// @param data Receiver callback data.
    function _safeTransfer(address from, address to, uint256 tokenId, bytes memory data) internal {
        if (!_isApprovedOrOwner(msg.sender, tokenId)) revert ERC721InsufficientApproval(msg.sender, tokenId);
        _transfer(from, to, tokenId);
        _checkOnERC721Received(msg.sender, from, to, tokenId, data);
    }

    /// @notice Shared withdrawal state transition; does not make external calls.
    /// @dev Entry points enforce onlyVault, pause state, reentrancy protection, and callback policy.
    /// @param tokenId Live token actually owned by the current custodian.
    /// @param recipient Nonzero recipient other than this contract or the custodian.
    /// @return custodian Owner from whom the token was withdrawn.
    function _withdraw(uint256 tokenId, address recipient) internal returns (address custodian) {
        custodian = vaultCustodian;
        if (recipient == custodian) revert InvalidWithdrawalRecipient(recipient);
        if (ownerOf(tokenId) != custodian) revert TokenNotInVaultCustody(tokenId);
        _transfer(custodian, recipient, tokenId);
        emit SlabWithdrawn(tokenId, recipient);
    }

    /// @notice Performs the OpenZeppelin-style receiver check only for code-bearing recipients.
    /// @dev Bubbles nonempty receiver revert data verbatim; empty reverts or a wrong magic value
    ///      use ERC721InvalidReceiver. Caller must complete all movement state updates first.
    /// @param operator Account initiating the safe transfer or withdrawal.
    /// @param from Previous owner.
    /// @param to New owner receiving the callback.
    /// @param tokenId Transferred token id.
    /// @param data Data forwarded to the receiver.
    function _checkOnERC721Received(
        address operator,
        address from,
        address to,
        uint256 tokenId,
        bytes memory data
    ) internal {
        if (to.code.length > 0) {
            try IERC721Receiver(to).onERC721Received(operator, from, tokenId, data) returns (bytes4 retval) {
                if (retval != IERC721Receiver.onERC721Received.selector) revert ERC721InvalidReceiver(to);
            } catch (bytes memory reason) {
                if (reason.length == 0) revert ERC721InvalidReceiver(to);
                assembly ("memory-safe") {
                    revert(add(reason, 0x20), mload(reason))
                }
            }
        }
    }

    /// @notice Converts an unsigned integer to its decimal ASCII representation.
    /// @param value Integer to format.
    /// @return Decimal string with no leading zeros, except for zero itself.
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
