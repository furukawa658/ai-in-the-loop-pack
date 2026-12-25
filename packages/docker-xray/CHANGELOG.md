# Changelog

## 0.1.0

- Initial release: read-only Dockerfile preflight through VS Code Problems, CLI, and MCP.
- Pinning rules for base images, external images, build-argument images, and apt, apk, pip, and global npm installs.
- Build-context rules for COPY/ADD sources that are missing, differ in letter case, leave the context, or are excluded by `.dockerignore`.
- Stage rules for unknown, later, self, out-of-range, and duplicate stage references in `FROM`, `COPY --from`, and `RUN --mount`.
- Workspace boundary enforcement for the Dockerfile, build context, and report paths.
