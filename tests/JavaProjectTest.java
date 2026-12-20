import java.io.*;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Set;
import java.util.jar.*;

// Exercise the same local dependency discovery without touching the user's caches.
class JavaProjectTest {
    static Path create(Path path) throws Exception {
        Files.createDirectories(path.getParent());
        return Files.createFile(path);
    }

    public static void main(String[] args) throws Exception {
        Path root = Path.of("").toRealPath();
        Path maven = root.resolve(".m2/repository/org/example/lib/1.0");
        Path gradle = root.resolve("gradle/caches/modules-2/files-2.1/org.example/other/2.0");
        Path first = create(maven.resolve("lib-1.0.jar"));
        Path second = create(gradle.resolve("abc/other-2.0.jar"));
        Path firstSource = create(maven.resolve("lib-1.0-sources.jar"));
        Path secondSource = create(gradle.resolve("def/other-2.0-sources.jar"));
        Files.writeString(root.resolve("pom.xml"), "<project><properties><lib.version>1.0</lib.version></properties>"
                + "<dependencies><dependency><groupId>org.example</groupId><artifactId>lib</artifactId>"
                + "<version>${lib.version}</version></dependency></dependencies></project>");
        Files.writeString(create(root.resolve("module/build.gradle.kts")),
                "dependencies { implementation(\"org.example:other:2.0\") }");
        Path src = Files.createDirectories(root.resolve("module/src/main/java"));
        var project = new FeatherJava.Project(root.toString(), "module/src/main/java/org/test/App.java");
        assert project.sources.contains(src);
        assert project.binaries.equals(Set.of(first, second));
        assert firstSource.equals(project.sourceJars.get(first));
        assert secondSource.equals(project.sourceJars.get(second));
        assert new FeatherJava.Project("", "App.java").binaries.isEmpty();

        // The library browser can still show declarations without sources,
        // network access, or a previously installed decompiler.
        try (var jar = new JarOutputStream(Files.newOutputStream(first))) {
            jar.putNextEntry(new JarEntry("JavaProjectTest.class"));
            Files.copy(root.resolve("JavaProjectTest.class"), jar);
        }
        var libs = new FeatherLibraries(project, "", true);
        var listing = browse(libs, -2, "");
        assert listing.readInt() == 0 && FeatherJava.read(listing).isEmpty();
        int count = listing.readInt();
        String prefix = null;
        for (int i = 0; i < count; i++) {
            String path = FeatherJava.read(listing);
            if (FeatherJava.read(listing).equals("lib-1.0.jar")) prefix = path;
            listing.readInt();
            listing.readInt();
        }
        assert prefix != null;
        var opened = browse(libs, -4, prefix + "JavaProjectTest.class");
        assert opened.readInt() == 0;
        assert FeatherJava.read(opened).startsWith("api:/");
        assert FeatherJava.read(opened).contains("main(java.lang.String[])");
    }

    static DataInputStream browse(FeatherLibraries libs, int operation, String path) throws Exception {
        var bytes = new ByteArrayOutputStream();
        libs.browse(operation, path, new DataOutputStream(bytes));
        return new DataInputStream(new ByteArrayInputStream(bytes.toByteArray()));
    }
}
