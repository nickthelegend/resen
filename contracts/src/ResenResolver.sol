// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nivesh Gajengi
pragma solidity 0.8.26;

/// @title ResenResolver: the ENS resolver set on the mandate name and its agent subnames.
/// @notice A standard ENS text/addr resolver (readable by the ENSv2 Universal Resolver and any ENS app) with
/// per-record write delegation in the spirit of ENSv2's `authorizeTextRoles`: the desk owner writes every
/// record, and may let one account write exactly one text key of one name. Resen grants its leash market
/// the "status" key of each agent name and nothing else.
contract ResenResolver {
    error NotAuthorised(bytes32 node, string key, address caller);
    error NotOwner();

    event TextChanged(bytes32 indexed node, string indexed indexedKey, string key, string value);
    event AddrChanged(bytes32 indexed node, address a);
    event TextWriterSet(bytes32 indexed node, string key, address indexed account, bool allowed);

    address public immutable owner;
    mapping(bytes32 => mapping(string => string)) private _texts;
    mapping(bytes32 => address) private _addrs;
    /// node => keccak(key) => account => may write that one text record
    mapping(bytes32 => mapping(bytes32 => mapping(address => bool))) public textWriter;

    constructor(address _owner) {
        owner = _owner;
    }

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    function authorizeText(bytes32 node, string calldata key, address account, bool allowed) external onlyOwner {
        textWriter[node][keccak256(bytes(key))][account] = allowed;
        emit TextWriterSet(node, key, account, allowed);
    }

    function setText(bytes32 node, string calldata key, string calldata value) external {
        if (msg.sender != owner && !textWriter[node][keccak256(bytes(key))][msg.sender]) {
            revert NotAuthorised(node, key, msg.sender);
        }
        _texts[node][key] = value;
        emit TextChanged(node, key, key, value);
    }

    function setAddr(bytes32 node, address a) external onlyOwner {
        _addrs[node] = a;
        emit AddrChanged(node, a);
    }

    function text(bytes32 node, string calldata key) external view returns (string memory) {
        return _texts[node][key];
    }

    function addr(bytes32 node) external view returns (address) {
        return _addrs[node];
    }

    /// @notice ENSIP-9 multicoin addr; only ETH (coin type 60) is stored.
    function addr(bytes32 node, uint256 coinType) external view returns (bytes memory) {
        if (coinType != 60 || _addrs[node] == address(0)) return "";
        return abi.encodePacked(_addrs[node]);
    }

    function multicall(bytes[] calldata data) external returns (bytes[] memory results) {
        results = new bytes[](data.length);
        for (uint256 i; i < data.length; i++) {
            (bool ok, bytes memory ret) = address(this).delegatecall(data[i]);
            if (!ok) {
                assembly {
                    revert(add(ret, 32), mload(ret))
                }
            }
            results[i] = ret;
        }
    }

    function supportsInterface(bytes4 id) external pure returns (bool) {
        return id == 0x01ffc9a7 // ERC-165
            || id == 0x3b3b57de // addr(bytes32)
            || id == 0xf1cb7e06 // addr(bytes32,uint256)
            || id == 0x59d1d43c; // text(bytes32,string)
    }
}
