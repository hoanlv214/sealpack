// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Vm} from "forge-std/Vm.sol";

/// @notice Models Arc's unified USDC pool: ERC-20 (6 dec) balance == native balance / 1e12,
/// and every ERC-20 movement moves native balance (via the vm.deal cheatcode).
/// Intended to be `vm.etch`ed at 0x3600...0000 (runtime code only; storage starts empty).
contract ArcUSDCMock {
    Vm internal constant vm = Vm(0x7109709ECfa91a80626fF3989D68f67F5b1DD12D);

    uint8 public constant decimals = 6;
    string public constant name = "USDC";
    string public constant symbol = "USDC";

    mapping(address => mapping(address => uint256)) internal _allowance;
    mapping(address => bool) public blocklisted;

    error ERC20InsufficientBalance(address sender, uint256 balance, uint256 needed);
    error ERC20InsufficientAllowance(address spender, uint256 allowance, uint256 needed);
    error Blocklisted(address account);

    event Transfer(address indexed from, address indexed to, uint256 value);
    event Approval(address indexed owner, address indexed spender, uint256 value);

    function setBlocklisted(address account, bool flag) external {
        blocklisted[account] = flag;
    }

    function balanceOf(address account) public view returns (uint256) {
        return account.balance / 1e12;
    }

    function allowance(address owner, address spender) external view returns (uint256) {
        return _allowance[owner][spender];
    }

    function approve(address spender, uint256 value) external returns (bool) {
        _allowance[msg.sender][spender] = value;
        emit Approval(msg.sender, spender, value);
        return true;
    }

    function transfer(address to, uint256 value) external returns (bool) {
        _move(msg.sender, to, value);
        return true;
    }

    function transferFrom(address from, address to, uint256 value) external returns (bool) {
        uint256 current = _allowance[from][msg.sender];
        if (current != type(uint256).max) {
            if (current < value) revert ERC20InsufficientAllowance(msg.sender, current, value);
            _allowance[from][msg.sender] = current - value;
        }
        _move(from, to, value);
        return true;
    }

    /// @dev Amount actually credited to the receiver. Overridden by the fee variant.
    function _received(uint256 sent) internal pure virtual returns (uint256) {
        return sent;
    }

    function _move(address from, address to, uint256 value) internal virtual {
        if (blocklisted[from]) revert Blocklisted(from);
        if (blocklisted[to]) revert Blocklisted(to);
        uint256 bal = balanceOf(from);
        if (bal < value) revert ERC20InsufficientBalance(from, bal, value);
        if (from != to) {
            vm.deal(from, from.balance - value * 1e12);
            vm.deal(to, to.balance + _received(value) * 1e12);
        }
        emit Transfer(from, to, value);
    }
}

/// @notice Burns one base unit on every transfer (receiver gets value - 1).
contract ArcUSDCFeeOnTransferMock is ArcUSDCMock {
    function _received(uint256 sent) internal pure override returns (uint256) {
        return sent == 0 ? 0 : sent - 1;
    }
}

/// @notice After each transfer, calls `onUSDC()` on any contract sender/receiver (best effort).
contract ArcUSDCHookMock is ArcUSDCMock {
    function _move(address from, address to, uint256 value) internal override {
        super._move(from, to, value);
        _hook(to);
        if (from != to) _hook(from);
    }

    function _hook(address target) internal {
        if (target.code.length > 0 && target != msg.sender) {
            // solhint-disable-next-line avoid-low-level-calls
            (bool ok,) = target.call(abi.encodeWithSignature("onUSDC()"));
            ok;
        }
    }
}

/// @notice Reports 18 decimals; used to hit the constructor's InvalidUsdcDecimals revert.
contract WrongDecimalsUSDC {
    function decimals() external pure returns (uint8) {
        return 18;
    }
}

/// @notice Generic caller used as a payer / payout recipient that tries to re-enter.
contract ReentrancyAttacker {
    address public target;
    bytes public payload;
    bool public armed;
    bool public attempted;
    bool public succeeded;
    bytes public revertData;

    function arm(address t, bytes calldata p) external {
        target = t;
        payload = p;
        armed = true;
        attempted = false;
        succeeded = false;
        delete revertData;
    }

    function onUSDC() external {
        if (!armed) return;
        armed = false;
        attempted = true;
        (bool ok, bytes memory r) = target.call(payload);
        succeeded = ok;
        revertData = r;
    }

    function exec(address t, bytes calldata p) external payable returns (bytes memory) {
        (bool ok, bytes memory r) = t.call{value: msg.value}(p);
        if (!ok) {
            assembly {
                revert(add(r, 32), mload(r))
            }
        }
        return r;
    }

    function revertSelector() external view returns (bytes4 sel) {
        bytes memory r = revertData;
        if (r.length >= 4) {
            assembly {
                sel := mload(add(r, 32))
            }
        }
    }
}
