using System.Globalization;
using System.Text;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using Anemo.Desktop.Core.Commands;
using Anemo.Desktop.Core.Protocol;

namespace Anemo.Desktop.Core.CodeJobs;

/// <summary>
/// Job-scoped LLM proxy details passed by Anemo when an OpenCode job runs an
/// <c>anemo/&lt;provider&gt;/&lt;model&gt;</c> model (Anemo Desktop 1.13.0).
/// The bearer token lives only in the child process environment (<see cref="ProxyKeyEnv"/>)
/// and is referenced from <c>opencode.json</c> via <c>{env:ANEMO_OPENCODE_PROXY_KEY}</c>
/// so no secret is written to disk or the command line.
/// </summary>
public sealed record OpenCodeProxySpec(
    string Protocol,
    string Path,
    string Token,
    string ModelId,
    string DisplayName,
    int ContextLimit,
    int OutputLimit,
    bool Vision);

/// <summary>Helpers for running OpenCode CLI (<c>opencode</c>) jobs and commands (1.13.0).</summary>
public static partial class OpenCodeSupport
{
    public const string ProxyKeyEnv = "ANEMO_OPENCODE_PROXY_KEY";
    public const string ProxyPathPrefix = "/api/code/llm-proxy/";

    private const int DefaultContextLimit = 128_000;
    private const int DefaultOutputLimit = 16_384;

    /// <summary>Parses optional <c>opencode_proxy</c> object from <c>code_start</c> args.</summary>
    internal static OpenCodeProxySpec? ParseProxy(Args args)
    {
        if (!args.Has("opencode_proxy"))
        {
            return null;
        }

        if (args.Node("opencode_proxy") is not JsonObject obj)
        {
            throw CommandException.Failed("“opencode_proxy” must be a JSON object.");
        }

        var protocol = Wire.Str(obj, "protocol");
        if (protocol is not ("openai" or "anthropic"))
        {
            throw CommandException.Failed("“opencode_proxy.protocol” must be “openai” or “anthropic”.");
        }

        var path = Wire.Str(obj, "path");
        if (string.IsNullOrWhiteSpace(path)
            || !path.StartsWith(ProxyPathPrefix, StringComparison.Ordinal)
            || path.Length > 200
            || !ProxyPathPattern().IsMatch(path))
        {
            throw CommandException.Failed("“opencode_proxy.path” isn't a valid Anemo LLM proxy path.");
        }

        var token = Wire.Str(obj, "token");
        if (string.IsNullOrWhiteSpace(token) || token.Length > 256)
        {
            throw CommandException.Failed("“opencode_proxy.token” must be a non-empty proxy token.");
        }

        var modelId = Wire.Str(obj, "model_id");
        if (string.IsNullOrWhiteSpace(modelId) || !ModelIdPattern().IsMatch(modelId))
        {
            throw CommandException.Failed("“opencode_proxy.model_id” isn't a valid model identifier.");
        }

        var displayName = Wire.Str(obj, "display_name");
        if (string.IsNullOrWhiteSpace(displayName))
        {
            displayName = modelId;
        }
        else if (displayName.Length > 200)
        {
            displayName = displayName[..200];
        }

        var contextLimit = IntOrDefault(obj["context_limit"], DefaultContextLimit, 1024, 4_000_000);
        var outputLimit = IntOrDefault(obj["output_limit"], DefaultOutputLimit, 256, 1_000_000);
        var vision = obj["vision"] is not JsonValue v || v.GetValueKind() != System.Text.Json.JsonValueKind.False;
        return new OpenCodeProxySpec(protocol, path, token, modelId, displayName, contextLimit, outputLimit, vision);
    }

    /// <summary>Builds the full proxy base URL from Anemo Desktop's configured server address.</summary>
    public static string BuildBaseUrl(string? serverAddress, string proxyPath)
    {
        if (string.IsNullOrWhiteSpace(serverAddress)
            || !Uri.TryCreate(serverAddress.Trim(), UriKind.Absolute, out var uri)
            || (uri.Scheme != Uri.UriSchemeHttp && uri.Scheme != Uri.UriSchemeHttps))
        {
            throw CommandException.Failed("Anemo Desktop has no valid server address configured for the OpenCode proxy.");
        }

        return serverAddress.Trim().TrimEnd('/') + proxyPath;
    }

    /// <summary>
    /// Builds the job-scoped <c>opencode.json</c> pointing provider <c>anemo</c> at Anemo's proxy.
    /// Supports both OpenCode 2 (<c>providers</c>/<c>package</c>/<c>settings</c>) and OpenCode 1
    /// (<c>provider</c>/<c>npm</c>/<c>options</c>). Never writes the token into the file.
    /// </summary>
    public static string BuildConfigJson(OpenCodeProxySpec proxy, string baseUrl, int majorVersion)
    {
        const string envRef = "{env:" + ProxyKeyEnv + "}";
        if (majorVersion >= 2)
        {
            var inputCaps = new JsonArray(JsonValue.Create("text"));
            if (proxy.Vision)
            {
                inputCaps.Add(JsonValue.Create("image"));
            }

            var pkg = proxy.Protocol == "anthropic"
                ? "@opencode/ai/providers/anthropic-compatible"
                : "@opencode/ai/providers/openai-compatible";
            var root = new JsonObject
            {
                ["$schema"] = "https://opencode.ai/config.json",
                ["providers"] = new JsonObject
                {
                    ["anemo"] = new JsonObject
                    {
                        ["name"] = "Anemo",
                        ["package"] = pkg,
                        ["settings"] = new JsonObject
                        {
                            ["baseURL"] = baseUrl,
                            ["apiKey"] = envRef,
                        },
                        ["models"] = new JsonObject
                        {
                            [proxy.ModelId] = new JsonObject
                            {
                                ["name"] = proxy.DisplayName,
                                ["capabilities"] = new JsonObject
                                {
                                    ["tools"] = true,
                                    ["input"] = inputCaps,
                                    ["output"] = new JsonArray(JsonValue.Create("text")),
                                },
                                ["limit"] = new JsonObject
                                {
                                    ["context"] = proxy.ContextLimit,
                                    ["output"] = proxy.OutputLimit,
                                },
                            },
                        },
                    },
                },
            };
            return Wire.Json(root);
        }

        var npm = proxy.Protocol == "anthropic" ? "@ai-sdk/anthropic" : "@ai-sdk/openai-compatible";
        var v1Root = new JsonObject
        {
            ["$schema"] = "https://opencode.ai/config.json",
            ["provider"] = new JsonObject
            {
                ["anemo"] = new JsonObject
                {
                    ["name"] = "Anemo",
                    ["npm"] = npm,
                    ["options"] = new JsonObject
                    {
                        ["baseURL"] = baseUrl,
                        ["apiKey"] = envRef,
                    },
                    ["models"] = new JsonObject
                    {
                        [proxy.ModelId] = new JsonObject
                        {
                            ["name"] = proxy.DisplayName,
                            ["limit"] = new JsonObject
                            {
                                ["context"] = proxy.ContextLimit,
                                ["output"] = proxy.OutputLimit,
                            },
                        },
                    },
                },
            },
        };
        return Wire.Json(v1Root);
    }

    /// <summary>Parses the major version from <c>opencode --version</c>; defaults to 2 when unknown.</summary>
    public static int ParseMajorVersion(string? output)
    {
        if (!string.IsNullOrWhiteSpace(output)
            && VersionPattern().Match(output) is { Success: true } match
            && int.TryParse(match.Groups[1].Value, NumberStyles.Integer, CultureInfo.InvariantCulture, out var major)
            && major >= 1)
        {
            return major;
        }

        return 2;
    }

    /// <summary>Arguments for <c>opencode run</c> (headless JSON event stream, auto-approved tools).</summary>
    public static IReadOnlyList<string> BuildRunArguments(
        string? resume,
        string? model,
        string? effort,
        int majorVersion,
        IReadOnlyList<string>? imagePaths = null)
    {
        var args = new List<string> { "run" };
        if (majorVersion >= 2)
        {
            args.AddRange(["--standalone", "--format", "json", "--auto", "--thinking"]);
        }
        else
        {
            args.AddRange(["--format", "json", "--thinking"]);
        }

        if (resume is not null)
        {
            args.AddRange(["--session", resume]);
        }

        if (majorVersion >= 2)
        {
            if (model is not null)
            {
                var fullModel = effort is not null && !model.Contains('#', StringComparison.Ordinal)
                    ? $"{model}#{effort}"
                    : model;
                args.AddRange(["--model", fullModel]);
            }
        }
        else
        {
            string? v1Variant = effort;
            if (model is not null)
            {
                var hash = model.IndexOf('#', StringComparison.Ordinal);
                var baseModel = hash >= 0 ? model[..hash] : model;
                if (v1Variant is null && hash >= 0 && hash + 1 < model.Length)
                {
                    v1Variant = model[(hash + 1)..];
                }

                args.AddRange(["--model", baseModel]);
            }

            if (v1Variant is not null)
            {
                args.AddRange(["--variant", v1Variant]);
            }
        }

        if (imagePaths is not null)
        {
            foreach (var imagePath in imagePaths)
            {
                args.AddRange(["--file", imagePath]);
            }
        }

        return args;
    }

    /// <summary>Arguments for <c>opencode models</c>.</summary>
    public static IReadOnlyList<string> BuildModelsArguments() => ["models"];

    /// <summary>
    /// The Windows <c>cmd.exe</c> command line for an OpenCode job: full path to <c>opencode</c>,
    /// prompt from <c>prompt.txt</c> on stdin, JSON events to <c>out.jsonl</c>, stderr to <c>err.txt</c>.
    /// </summary>
    public static string BuildCommandLine(
        string opencode,
        string jobFolder,
        string? resume,
        string? model,
        string? effort,
        int majorVersion,
        IReadOnlyList<string>? imagePaths = null)
    {
        var line = new StringBuilder(Quote(opencode));
        var args = BuildRunArguments(resume, model, effort, majorVersion, imagePaths);
        for (var i = 0; i < args.Count; i++)
        {
            var arg = args[i];
            line.Append(' ');
            var needsQuote = i > 0 && args[i - 1] == "--file";
            line.Append(needsQuote ? Quote(arg) : arg);
        }

        line.Append(" < ").Append(Quote(Path.Combine(jobFolder, JobFolder.Prompt)))
            .Append(" > ").Append(Quote(Path.Combine(jobFolder, JobFolder.Out)))
            .Append(" 2> ").Append(Quote(Path.Combine(jobFolder, JobFolder.Err)));
        return "/d /v:off /s /c \"" + line + "\"";
    }

    private static string Quote(string path) => "\"" + path + "\"";

    private static int IntOrDefault(JsonNode? node, int fallback, int min, int max)
    {
        if (node is JsonValue v && Wire.Number(v) is { } num && num == Math.Floor(num))
        {
            return (int)Math.Clamp(num, min, max);
        }

        return fallback;
    }

    [GeneratedRegex(@"^/api/code/llm-proxy/[A-Za-z0-9/_-]{1,160}\z")]
    private static partial Regex ProxyPathPattern();

    [GeneratedRegex(@"^[A-Za-z0-9][A-Za-z0-9._:/-]{0,189}\z")]
    private static partial Regex ModelIdPattern();

    [GeneratedRegex(@"\b(\d+)\.\d+")]
    private static partial Regex VersionPattern();
}
