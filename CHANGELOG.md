# Changelog

All notable changes to the API SaaS Decision Engine will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.2.0] - 2027-01-01

### Added
- CONTRIBUTING.md with development and contribution guidelines
- CHANGELOG.md
- docs/README.md as a documentation index
- Enhanced top-level README with clearer value proposition and structure

### Changed
- Improved README clarity and professional presentation
- Version bumped to 0.2.0 across package.json, OpenAPI spec, A2A agent card, and MCP serverInfo

### Performance
- API key authentication now looks up keys by their stored 13-character prefix before running scrypt, so a request verifies one candidate (or zero for unknown tokens) instead of every stored key

### Fixed
- README test count (85, was 45) and MCP surface counts (11 tools and 7 resources, was 9 and 5)
- A malformed percent-escape in a path parameter returns `400` instead of an unhandled `500`

### Security
- Webhook SSRF guard now also blocks IPv4-mapped/compatible IPv6 (`[::ffff:127.0.0.1]`), IPv6 unspecified, link-local and multicast addresses, CGNAT `100.64.0.0/10` and IPv4 multicast/reserved ranges
- The guard also unwraps IPv4-translated (`::ffff:0:a.b.c.d`), NAT64 (`64:ff9b::/96`) and single-hextet compatible (`[::101]`) forms, and stored webhook URLs are re-checked before every delivery
- `verifyCredential` rejects oversized scrypt parameters, closing a CPU-exhaustion vector in credential verification
- All GitHub Actions are pinned to full commit SHAs across every workflow and the run-forecast composite action

## [0.1.0] - 2026-11-25

### Added
- Initial driver-based financial model for API SaaS
- HTTP API with OpenAPI 3.1 specification
- MCP server
- CLI with scenario, sensitivity, goal-seek, Monte Carlo, and agent ask commands
- Interactive dashboard
- Async DAG engine and declarative pipelines
- Multi-agent mesh with master agent and A2A support
- Post-quantum cryptography hybrid chains (ML-KEM-768 + X25519, ML-DSA-65 + Ed25519)
- Business credit platform (intake, documents, foundation, credit builder, funding match, strategy)
- Policy guardrails and pricing decision pack
- Secret scanning, GitHub Actions CI, and security documentation
- Zero npm dependency design (Node ≥ 22.5)
