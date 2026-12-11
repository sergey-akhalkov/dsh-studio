// Windows launcher for the fake gh. Node cannot spawn an extensionless .cmd
// without a shell, so the acceptance compiles this small console shim to
// `gh.exe` and forwards the exact argv to the fake script through Node.
using System;
using System.Diagnostics;
using System.Text;

public class Program
{
    private static string Quote(string value)
    {
        if (value.Length > 0 && value.IndexOfAny(new char[] { ' ', '\t', '\n', '\v', '"' }) < 0)
            return value;
        var builder = new StringBuilder();
        builder.Append('"');
        var backslashes = 0;
        foreach (var character in value)
        {
            if (character == '\\')
            {
                backslashes += 1;
                builder.Append(character);
            }
            else if (character == '"')
            {
                builder.Append('\\', backslashes + 1);
                builder.Append('"');
                backslashes = 0;
            }
            else
            {
                builder.Append(character);
                backslashes = 0;
            }
        }
        builder.Append('\\', backslashes);
        builder.Append('"');
        return builder.ToString();
    }

    public static int Main(string[] args)
    {
        var start = new ProcessStartInfo();
        start.FileName = __NODE__;
        var commandLine = new StringBuilder();
        commandLine.Append(Quote(__SCRIPT__));
        foreach (var argument in args)
        {
            commandLine.Append(' ');
            commandLine.Append(Quote(argument));
        }
        start.Arguments = commandLine.ToString();
        start.UseShellExecute = false;
        using (var process = Process.Start(start))
        {
            process.WaitForExit();
            return process.ExitCode;
        }
    }
}
