import com.codespace.android.WorkspaceSensitivePath;

public final class WorkspaceSensitivePathHarness {
    private static int checks;

    private static void expect(String path, boolean expected) {
        boolean actual = WorkspaceSensitivePath.isSensitive(path);
        if (actual != expected) {
            throw new AssertionError("WorkspaceSensitivePath.isSensitive(" + path + ") expected " + expected + " but got " + actual);
        }
        checks++;
    }

    public static void main(String[] args) {
        expect(".env", true);
        expect(".env.production", true);
        expect("config/.env.local", true);
        expect("/data/user/0/com.codespace/workspace/.env (23 bytes)", true);
        expect("saf://workspace/.ssh/id_ed25519", true);
        expect(".git/config", true);
        expect(".aws/credentials", true);
        expect(".azure/credentials.json", true);
        expect(".npmrc", true);
        expect(".pypirc", true);
        expect("secrets.yaml", true);
        expect("credential.json", true);
        expect("keys/id_rsa.pub", true);
        expect("deploy/server.pem", true);
        expect("certs/client.key", true);
        expect("deploy/client.p12", true);
        expect("deploy/client.pfx", true);
        expect("README.md", false);
        expect("src/main.kt", false);
        expect("npmrc", false);
        expect("mycredentials.json", false);
        expect("id_rsa_backup.txt", false);
        expect("envs/production.json", false);
        expect("src/keys.md", false);
        expect(".gitignore", false);
        expect("", false);
        expect(null, false);
        System.out.println("WorkspaceSensitivePath: " + checks + "/" + checks + " checks passed");
    }
}
