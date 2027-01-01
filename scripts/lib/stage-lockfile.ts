import { fromYaml } from "@t3tools/shared/schemaYaml";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

const LockfileDocument = fromYaml(Schema.Record(Schema.String, Schema.Unknown));
const decodeLockfileDocument = Schema.decodeEffect(LockfileDocument);
const encodeLockfileDocument = Schema.encodeEffect(LockfileDocument);
const decodeLockfile = Schema.decodeUnknownEffect(
  Schema.Struct({
    catalogs: Schema.Struct({
      default: Schema.Record(Schema.String, Schema.Struct({ specifier: Schema.String })),
    }),
    importers: Schema.Record(
      Schema.String,
      Schema.Struct({
        dependencies: Schema.optional(
          Schema.Record(
            Schema.String,
            Schema.Struct({ specifier: Schema.String, version: Schema.String }),
          ),
        ),
      }),
    ),
  }),
);

/**
 * Writes the workspace lockfile with the stage as its only project, for a frozen install. pnpm then
 * fails the build when a manifest, patch, override, or package differs from what the workspace pins.
 */
export const writeStageLockfile = Effect.fn("writeStageLockfile")(function* (input: {
  readonly repoRoot: string;
  readonly stageDir: string;
  /** Workspace projects that declare the staged dependencies; the first match wins. */
  readonly projects: ReadonlyArray<string>;
  readonly dependencies: Record<string, string>;
  readonly devDependencies?: Record<string, string>;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const contents = yield* fs.readFileString(path.join(input.repoRoot, "pnpm-lock.yaml"));
  // pnpm keeps its own version in a leading document; the last one holds the dependencies.
  const document = yield* decodeLockfileDocument(
    contents.slice(contents.lastIndexOf("\n---\n") + 1),
  );
  const { catalogs, importers } = yield* decodeLockfile(document);
  const lock = (dependencies: Record<string, string> = {}) =>
    Object.fromEntries(
      Object.entries(dependencies).map(([name, specifier]) => {
        const locked = input.projects
          .map((project) => importers[project]?.dependencies?.[name])
          .find((entry) => entry !== undefined);
        // Platform binaries are another package's dependencies, staged by exact version.
        if (locked === undefined) return [name, { specifier, version: specifier }];
        return [
          name,
          locked.specifier === "catalog:"
            ? { ...locked, specifier: catalogs.default[name]?.specifier ?? specifier }
            : locked,
        ];
      }),
    );
  // A frozen install also compares settings, and the stage has none of these three.
  const {
    catalogs: _catalogs,
    packageExtensionsChecksum: _packageExtensionsChecksum,
    pnpmfileChecksum: _pnpmfileChecksum,
    ...pinned
  } = document;
  const staged = yield* encodeLockfileDocument({
    ...pinned,
    importers: {
      ".": {
        dependencies: lock(input.dependencies),
        devDependencies: lock(input.devDependencies),
      },
    },
  });
  yield* fs.writeFileString(path.join(input.stageDir, "pnpm-lock.yaml"), staged);
});
