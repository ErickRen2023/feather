// Launched by the selected JDK in a private temporary directory. Only parse
// and attribute snapshots. A trusted classpath can opt in to Lombok alone.
import com.sun.source.tree.*;
import com.sun.source.util.*;
import java.io.*;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.util.*;
import java.util.regex.*;
import java.util.zip.*;
import javax.lang.model.element.*;
import javax.lang.model.type.*;
import javax.tools.*;
import javax.xml.parsers.DocumentBuilderFactory;
import org.w3c.dom.Node;

class FeatherJava {
    private static final JavaCompiler COMPILER = ToolProvider.getSystemJavaCompiler();
    private static final List<String> OPTIONS = List.of("-proc:none", "-implicit:none", "-Xlint:none");
    static final int MAX_SOURCE = 5 * 1024 * 1024;

    static String read(DataInputStream input) throws IOException {
        return new String(input.readNBytes(input.readInt()), StandardCharsets.UTF_8);
    }

    static void write(DataOutputStream output, String value) throws IOException {
        byte[] bytes = value.getBytes(StandardCharsets.UTF_8);
        output.writeInt(bytes.length);
        output.write(bytes);
    }

    // SourceVersion includes releases no longer supported by --release. Probe the
    // compiler once per JVM without compiling any project code or parsing CLI text.
    static void sendReleases(DataOutputStream output) throws IOException {
        List<Integer> releases = new ArrayList<>();
        for (int n = Runtime.version().feature(); n >= 6; n--) {
            try (StandardJavaFileManager files = COMPILER.getStandardFileManager(null, null, StandardCharsets.UTF_8)) {
                COMPILER.getTask(Writer.nullWriter(), files, null,
                        List.of("-proc:none", "--release", Integer.toString(n)), null, List.of());
                releases.add(n);
            } catch (IllegalArgumentException unsupported) {
                // This compiler cannot target that platform.
            }
        }
        output.writeInt(releases.size());
        for (int n : releases) output.writeInt(n);
        output.flush();
    }

    public static void main(String[] args) throws IOException {
        DataInputStream input = new DataInputStream(new BufferedInputStream(System.in));
        DataOutputStream output = new DataOutputStream(System.out);
        System.setOut(new PrintStream(OutputStream.nullOutputStream()));
        sendReleases(output);
        while (true) {
            int pos;
            try {
                pos = input.readInt();
            } catch (EOFException eof) {
                return;
            }
            int assist = input.readUnsignedByte();
            int release = input.readInt();
            Locale locale = Locale.forLanguageTag(read(input));
            String root = read(input), path = read(input), text = read(input);
            String context = read(input), cfr = read(input), lombok = read(input);
            boolean managed = input.readBoolean();
            List<String> roots = new ArrayList<>();
            for (int n = input.readInt(); n > 0; n--) roots.add(read(input));
            List<String[]> archives = new ArrayList<>();
            for (int n = input.readInt(); n > 0; n--) archives.add(new String[]{read(input), read(input), read(input)});
            Map<String,String> snapshots = new LinkedHashMap<>();
            for (int n = input.readInt(); n > 0; n--) snapshots.put(read(input), read(input));
            ByteArrayOutputStream response = new ByteArrayOutputStream();
            try {
                Project project = new Project(root, context, managed);
                for (String dir : roots) {
                    Path source = Path.of(dir);
                    if (Files.isDirectory(source) && source.toRealPath().startsWith(Path.of(root))) project.sources.add(source);
                }
                for (String[] archive : archives) {
                    Path binary = Path.of(archive[0]);
                    project.binaries.add(binary);
                    if (!archive[1].isEmpty()) project.sourceJars.put(binary, Path.of(archive[1]));
                    project.labels.put(binary, archive[2]);
                }
                FeatherLibraries libraries = new FeatherLibraries(project, cfr, pos == -4);
                DataOutputStream out = new DataOutputStream(response);
                Result result = new Result();
                result.assist = assist;
                result.snapshots = snapshots;
                if (pos < -1) libraries.browse(pos, path, out);
                else {
                    analyze(project, libraries, root, path, text, pos, release, locale, lombok, result, out);
                    out.writeInt(0);
                }
                out.writeInt(result.related);
                if (result.related >= 0) out.writeInt(result.end);
                out.writeInt(result.resolved ? 1 : 0);
                out.writeInt(result.completions.size());
                for (String[] completion : result.completions.values())
                    for (String field : completion) write(out, field);
                write(out, result.hover);
                write(out, result.signature);
                out.writeInt(result.active);
                out.writeInt(result.locations.size());
                for (Location loc : result.locations) {
                    write(out, loc.path);
                    out.writeInt(loc.from);
                    out.writeInt(loc.to);
                }
                response.writeTo(output);
            } catch (Exception | StackOverflowError | LinkageError e) {
                output.writeInt(-1);
                write(output, e.toString());
            }
            output.flush();
        }
    }

    static JavaFileObject source(String name, String text) throws Exception {
        URI uri = new URI("mem", null, "/" + name, null);
        return snapshot(uri,text);
    }

    static JavaFileObject snapshot(URI uri, String text) {
        return new SimpleJavaFileObject(uri, JavaFileObject.Kind.SOURCE) {
            @Override public CharSequence getCharContent(boolean ignore) { return text; }
        };
    }

    static class Location {
        final String path;
        final int from, to;
        Location(String path, int from, int to) { this.path=path; this.from=from; this.to=to; }
    }
    static class Result {
        Map<String,String> snapshots;
        final List<Location> locations = new ArrayList<>();
        int related = -1, end;
        boolean resolved;
        int assist, active;
        String hover = "", signature = "";
        final Map<String, String[]> completions = new LinkedHashMap<>();
    }

    static void analyze(Project project, FeatherLibraries libraries, String root, String path, String text,
                        int pos, int release, Locale locale, String processor, Result result, DataOutputStream out) throws Exception {
        // A bare member expression is not a Java statement. Parse a synthetic
        // call so javac retains its receiver even halfway through a name.
        if (result.assist == 1 && pos >= 0 && pos <= text.length()) {
            int end = pos;
            while (pos > 0 && Character.isJavaIdentifierPart(text.charAt(pos-1))) pos--;
            while (end < text.length() && Character.isJavaIdentifierPart(text.charAt(end))) end++;
            if (pos > 0 && text.charAt(pos - 1) == '.')
                text = text.substring(0,pos) + "__feather__()" + text.substring(end);
        }
        JavaFileObject file = source(path, text);
        List<Diagnostic<? extends JavaFileObject>> issues = new ArrayList<>();
        DiagnosticListener<JavaFileObject> listener = d -> {
            if (d.getKind() == Diagnostic.Kind.ERROR && file.equals(d.getSource()) && issues.size() < 100)
                issues.add(d);
        };
        boolean library = path.contains(":/");
        try (StandardJavaFileManager files = COMPILER.getStandardFileManager(listener, null, StandardCharsets.UTF_8);
                FeatherLombok lombok = processor.isEmpty() || library ? null : new FeatherLombok(processor)) {
            files.setLocationFromPaths(StandardLocation.CLASS_PATH, project.binaries);
            files.setLocationFromPaths(StandardLocation.SOURCE_PATH, project.sources);
            List<String> options = new ArrayList<>(OPTIONS);
            if (release != 0 && !library) options.addAll(List.of("--release", Integer.toString(release)));
            List<JavaFileObject> inputs = new ArrayList<>(List.of(file));
            if (lombok != null) {
                JavacTask discovery = (JavacTask) COMPILER.getTask(Writer.nullWriter(), files, d -> {}, options, null, List.of(file));
                CompilationUnitTree original = FeatherLombok.collect(discovery, inputs, Path.of(root));
                // Lombok may remove the annotation tree during transformation.
                // Resolve a click on its type against the original compiler tree.
                if (pos >= 0 && result.assist == 0) {
                    AtCursor cursor = new AtCursor(Trees.instance(discovery), original, pos);
                    cursor.scan(original, null);
                    if (cursor.hit instanceof TypeElement && cursor.hit.getKind() == ElementKind.ANNOTATION_TYPE
                            && Trees.instance(discovery).getPath(cursor.hit) == null) {
                        out.writeInt(0);
                        if (!external(discovery, project, libraries, cursor.hit, release, out)) write(out, "");
                        return;
                    }
                }
                options.remove("-proc:none");
            }
            if (!result.snapshots.isEmpty()) {
                Set<String> seen = new HashSet<>();
                for (var input : inputs) if ("file".equals(input.toUri().getScheme()))
                    seen.add(Path.of(root).relativize(Path.of(input.toUri())).toString().replace('\\','/'));
                for (var entry : result.snapshots.entrySet()) {
                    if (!seen.contains(entry.getKey())) inputs.add(source(entry.getKey(), entry.getValue()));
                }
            }
            JavacTask task = (JavacTask) COMPILER.getTask(Writer.nullWriter(), files, listener, options, null, inputs);
            if (lombok != null) lombok.enable(task);
            List<CompilationUnitTree> units = new ArrayList<>();
            task.parse().forEach(units::add);
            CompilationUnitTree unit = units.get(0);
            task.analyze();
            out.writeInt(issues.size());
            for (Diagnostic<?> d : issues) {
                int start = (int) Math.max(0, Math.min(d.getStartPosition(), text.length() - 1));
                int end = (int) Math.min(text.length(), Math.max(start + 1, d.getEndPosition()));
                out.writeInt(start);
                out.writeInt(end);
                write(out, d.getMessage(locale));
            }
            if (result.assist >= 4 && pos >= 0) {
                find(task, units, pos, result);
                write(out, "");
                return;
            }
            if (result.assist != 0 && pos >= 0) {
                new Assistance(task, unit, pos, result, text).scan(unit, null);
                write(out, "");
                return;
            }
            if (pos >= 0) {
                Trees trees = Trees.instance(task);
                AtCursor finder = new AtCursor(trees, unit, pos);
                finder.scan(unit, null);
                Element hit = finder.hit;
                if (hit != null && hit.asType().getKind() != TypeKind.ERROR) {
                    TreePath declaration = trees.getPath(hit);
                    if (declaration == null && (hit instanceof TypeElement || hit.getEnclosingElement() instanceof TypeElement)) {
                        if (external(task, project, libraries, hit, release, out)) return;
                    } else if (declaration != null && (project.managed || library || hit instanceof ExecutableElement || !result.snapshots.isEmpty())) {
                        if (local(trees, declaration, hit, root, path, lombok, result, out)) return;
                    }
                } else if (finder.checked && lombok != null) {
                    // An unresolved generated call (e.g. AccessLevel.NONE) must
                    // not fall through to an unrelated same-name index result.
                    result.resolved = true;
                }
            }
            write(out, "");
        }
    }

    // Resolve both declarations and use sites in one attributed javac task.
    // Element equality distinguishes overloads, static imports and receivers.
    static void find(JavacTask task, List<CompilationUnitTree> units, int pos, Result result) {
        Trees trees = Trees.instance(task);
        CompilationUnitTree active = units.get(0);
        AtCursor cursor = new AtCursor(trees, active, pos) {
            void declaration(Tree tree, Name name) {
                if (pos < trees.getSourcePositions().getStartPosition(active, tree) ||
                    pos > trees.getSourcePositions().getEndPosition(active, tree)) return;
                int start = nameOffset(active, trees.getSourcePositions(), tree, name.toString());
                if (start >= 0 && start <= pos && pos <= start + name.length()) hit = trees.getElement(getCurrentPath());
            }
            @Override public Void visitClass(ClassTree node, Void p) {
                declaration(node, node.getSimpleName()); return super.visitClass(node,p);
            }
            @Override public Void visitVariable(VariableTree node, Void p) {
                declaration(node, node.getName()); return super.visitVariable(node,p);
            }
            @Override public Void visitMethod(MethodTree node, Void p) {
                declaration(node, node.getName()); return super.visitMethod(node,p);
            }
        };
        cursor.scan(active,null);
        Element symbol = cursor.hit;
        if (symbol == null || symbol.asType().getKind() == TypeKind.ERROR) return;
        result.resolved = true;
        for (CompilationUnitTree unit : units) {
            URI uri = unit.getSourceFile().toUri();
            if (!"mem".equals(uri.getScheme())) continue;
            String path = uri.getPath().substring(1);
            if (path.contains(":/")) continue;
            new AtCursor(trees,unit,-1) {
                @Override public Void visitImport(ImportTree node, Void p) {return null;}
                @Override void check(Tree node, Name name) {
                    if (result.assist != 4 || !symbol.getSimpleName().equals(name)) return;
                    Element candidate = trees.getElement(getCurrentPath());
                    if (!symbol.equals(candidate)) return;
                    int end = (int)trees.getSourcePositions().getEndPosition(unit,node);
                    if (end >= name.length() && result.locations.size() < 10000)
                        result.locations.add(new Location(path, end-name.length(), end));
                }
                void implementation(Tree node, Name name) {
                    if (result.assist != 5 || result.locations.size() >= 10000) return;
                    Element candidate = trees.getElement(getCurrentPath());
                    if (candidate == null || symbol.equals(candidate) || candidate.getModifiers().contains(Modifier.ABSTRACT)) return;
                    boolean matches = symbol instanceof TypeElement && candidate instanceof TypeElement &&
                        task.getTypes().isSubtype(task.getTypes().erasure(candidate.asType()),task.getTypes().erasure(symbol.asType()));
                    if (symbol instanceof ExecutableElement && candidate instanceof ExecutableElement &&
                        candidate.getEnclosingElement() instanceof TypeElement && symbol.getSimpleName().equals(name))
                        matches = task.getElements().overrides((ExecutableElement)candidate,(ExecutableElement)symbol,
                                                             (TypeElement)candidate.getEnclosingElement());
                    if (!matches) return;
                    int from = nameOffset(unit,trees.getSourcePositions(),node,name.toString());
                    if (from >= 0) result.locations.add(new Location(path,from,from+name.length()));
                }
                @Override public Void visitClass(ClassTree node, Void p) {
                    implementation(node,node.getSimpleName()); return super.visitClass(node,p);
                }
                @Override public Void visitMethod(MethodTree node, Void p) {
                    implementation(node,node.getName()); return super.visitMethod(node,p);
                }
            }.scan(unit,null);
        }
    }

    static class Assistance extends AtCursor {
        final JavacTask task;
        final Result result;
        final String text;
        Assistance(JavacTask task, CompilationUnitTree unit, int pos, Result result, String text) {
            super(Trees.instance(task), unit, pos);
            this.task = task;
            this.result = result;
            this.text = text;
        }

        @Override void check(Tree node, Name name) {
            super.check(node, name);
            if (result.assist == 2 && hit != null && hit.asType().getKind() != TypeKind.ERROR && result.hover.isEmpty()) {
                String doc = task.getElements().getDocComment(hit);
                result.hover = hit + " · " + hit.asType() + "\n" + hit.getEnclosingElement()
                        + (doc == null ? "" : "\n\n" + doc.trim());
            }
        }

        @Override public Void visitMemberSelect(MemberSelectTree node, Void p) {
            if (result.assist == 1 && node.getIdentifier().contentEquals("__feather__") &&
                    trees.getSourcePositions().getEndPosition(unit,node) == pos + node.getIdentifier().length()) {
                TreePath receiver = new TreePath(getCurrentPath(), node.getExpression());
                TypeMirror type = trees.getTypeMirror(receiver);
                if (type == null || type.getKind() != TypeKind.DECLARED) return null;
                DeclaredType declared = (DeclaredType) type;
                boolean staticOnly = trees.getElement(receiver) instanceof TypeElement;
                Scope scope = trees.getScope(getCurrentPath());
                for (Element member : task.getElements().getAllMembers((TypeElement) declared.asElement())) {
                    boolean method = member.getKind() == ElementKind.METHOD;
                    if (!method && !member.getKind().isField()) continue;
                    if (staticOnly && !member.getModifiers().contains(Modifier.STATIC)) continue;
                    if (!trees.isAccessible(scope, member, declared)) continue;
                    String label = member.getSimpleName().toString();
                    TypeMirror resolved = task.getTypes().asMemberOf(declared, member);
                    result.completions.putIfAbsent(label, new String[]{label, resolved.toString(), method ? "method" : "property"});
                    if (result.completions.size() >= 500) break;
                }
                return null;
            }
            return super.visitMemberSelect(node,p);
        }

        @Override public Void visitMethodInvocation(MethodInvocationTree node, Void p) {
            if (result.assist == 3) {
                long afterName = trees.getSourcePositions().getEndPosition(unit,node.getMethodSelect());
                long end = trees.getSourcePositions().getEndPosition(unit,node);
                if (afterName >= 0 && afterName < pos && pos <= end) {
                    Element method = trees.getElement(getCurrentPath());
                    if (method instanceof ExecutableElement) {
                        result.signature = method.toString();
                        int active = 0;
                        for (ExpressionTree argument : node.getArguments()) {
                            int after = (int)trees.getSourcePositions().getEndPosition(unit,argument);
                            if (after >= 0 && after < pos && text.substring(after,pos).contains(",")) active++;
                        }
                        result.active = active;
                    }
                }
            }
            return super.visitMethodInvocation(node,p);
        }
    }

    // Resolve the actual compiler symbol, including implicit java.lang, qualified imports,
    // generic type arguments and members. The project index handles local declarations.
    static class AtCursor extends TreePathScanner<Void, Void> {
        final Trees trees;
        final CompilationUnitTree unit;
        final int pos;
        Element hit;
        boolean checked;

        AtCursor(Trees trees, CompilationUnitTree unit, int pos) {
            this.trees = trees;
            this.unit = unit;
            this.pos = pos;
        }
        void check(Tree node, Name name) {
            long end = trees.getSourcePositions().getEndPosition(unit, node);
            if (end - name.length() <= pos && pos <= end) {
                checked = true;
                hit = trees.getElement(getCurrentPath());
            }
        }
        @Override public Void visitMemberReference(MemberReferenceTree node, Void p) {
            check(node, node.getName());
            return super.visitMemberReference(node, p);
        }
        @Override public Void visitIdentifier(IdentifierTree node, Void p) {
            check(node, node.getName());
            return null;
        }
        @Override public Void visitMemberSelect(MemberSelectTree node, Void p) {
            check(node, node.getIdentifier());
            return super.visitMemberSelect(node, p);
        }
    }

    static boolean external(JavacTask task, Project project, FeatherLibraries libraries, Element hit, int release, DataOutputStream out) throws Exception {
        TypeElement owner = (TypeElement) (hit instanceof TypeElement ? hit : hit.getEnclosingElement());
        TypeElement top = owner;
        while (top.getEnclosingElement() instanceof TypeElement) top = (TypeElement) top.getEnclosingElement();
        String entry = top.getQualifiedName().toString().replace('.', '/');
        ModuleElement module = task.getElements().getModuleOf(top);
        String moduleName = module == null || module.isUnnamed() ? null : module.getQualifiedName().toString();
        // --release 7/8 exposes pre-module symbols, but the installed sources are modular.
        if (moduleName == null && release > 0 && release < 9) {
            String pkg = task.getElements().getPackageOf(top).getQualifiedName().toString();
            for (Module candidate : ModuleLayer.boot().modules()) {
                if (!candidate.getPackages().contains(pkg)) continue;
                try (InputStream resource = candidate.getResourceAsStream(entry + ".class")) {
                    if (resource == null) continue;
                    moduleName = candidate.getName();
                    break;
                }
            }
        }
        FeatherLibraries.Source source = libraries.find(moduleName, entry);
        if (source == null) return false;
        String name = hit.getSimpleName().toString();
        if (hit.getKind() == ElementKind.CONSTRUCTOR) name = owner.getSimpleName().toString();
        String path = source.path, text = source.text;
        int offset;
        if (path.startsWith("api:/")) {
            // No attached sources. Show declarations from the class file, not invented bodies.
            StringBuilder api = new StringBuilder("// Binary API · ").append(owner.getQualifiedName()).append('\n');
            String header = owner.getKind().isInterface() ? "interface " : "class ";
            api.append(header);
            offset = api.length();
            api.append(owner.getSimpleName()).append(" {\n");
            for (Element member : owner.getEnclosedElements()) {
                if (member.getModifiers().contains(Modifier.PRIVATE) && member != hit) continue;
                if (!(member instanceof ExecutableElement || member instanceof VariableElement)) continue;
                api.append("    ");
                for (Modifier modifier : member.getModifiers()) api.append(modifier).append(' ');
                if (member.getKind() == ElementKind.METHOD)
                    api.append(((ExecutableElement) member).getReturnType()).append(' ');
                if (member instanceof VariableElement) api.append(member.asType()).append(' ');
                if (member.equals(hit)) offset = api.length();
                api.append(member).append(";\n");
            }
            text = api.append("}\n").toString();
        } else {
            text = text.replace("\r\n", "\n").replace('\r', '\n');
            offset = declaration(task, project, text, top.getSimpleName() + ".java", owner, hit, name);
        }
        if (offset < 0 || !text.startsWith(name, offset)) {
            name = owner.getSimpleName().toString();
            offset = Math.max(0, classOffset(text,name));
        }
        write(out, path);
        write(out, text);
        out.writeInt(offset);
        out.writeInt(Math.min(text.length(), offset + name.length()));
        return true;
    }

    static String fromZip(Path file, String name) {
        try (ZipFile zip = new ZipFile(file.toFile())) {
            ZipEntry entry = zip.getEntry(name);
            if (entry == null || entry.getSize() > MAX_SOURCE) return null;
            try (InputStream in = zip.getInputStream(entry)) {
                byte[] bytes = in.readNBytes(MAX_SOURCE + 1);
                if (bytes.length <= MAX_SOURCE) return new String(bytes, StandardCharsets.UTF_8);
            }
        } catch (IOException ignored) {
            // A missing or unreadable source archive falls back to the binary API.
        }
        return null;
    }

    static boolean local(Trees trees, TreePath declaration, Element hit, String root, String path,
                         FeatherLombok lombok, Result result, DataOutputStream out) throws Exception {
        CompilationUnitTree unit = declaration.getCompilationUnit();
        URI uri = unit.getSourceFile().toUri();
        String target = "mem".equals(uri.getScheme()) ? uri.getPath().substring(1) : path;
        if ("file".equals(uri.getScheme())) {
            Path file = Path.of(uri).toRealPath();
            if (root.isEmpty() || !file.startsWith(Path.of(root))) return false;
            target = Path.of(root).relativize(file).toString().replace('\\','/');
        }
        int[] generated = lombok == null ? null : lombok.locate(trees, declaration);
        int start, end;
        if (generated != null) {
            start = generated[0];
            end = generated[1];
            result.related = generated[2];
            result.end = generated[3];
        } else {
            String name = hit.getSimpleName().toString();
            start = nameOffset(unit, trees.getSourcePositions(), declaration.getLeaf(), name);
            end = start + name.length();
        }
        if (start < 0 || end <= start) return false;
        result.resolved = true;
        write(out, target);
        write(out, "");
        out.writeInt(start);
        out.writeInt(end);
        return true;
    }

    // Use lexical search only *inside* the declaration selected by javac.
    static int nameOffset(CompilationUnitTree unit, SourcePositions pos, Tree node, String name) {
        int start = (int)pos.getStartPosition(unit,node), end = (int)pos.getEndPosition(unit,node);
        if (start < 0 || end <= start || name.isEmpty()) return -1;
        String token = "\\b(" + Pattern.quote(name) + ")\\b";
        if (node instanceof ClassTree) token = "(?:class|interface|enum|record)\\s+" + token;
        if (node instanceof MethodTree) {
            MethodTree method = (MethodTree)node;
            token += "\\s*\\(";
            if (method.getReturnType() != null)
                start = Math.max(start, (int)pos.getEndPosition(unit,method.getReturnType()));
        }
        if (node instanceof VariableTree) {
            VariableTree variable = (VariableTree)node;
            if (variable.getType() != null)
                start = Math.max(start, (int)pos.getEndPosition(unit,variable.getType()));
        }
        try {
            String content = unit.getSourceFile().getCharContent(true).toString();
            if (start > end || end > content.length()) return -1;
            Matcher match = Pattern.compile(token).matcher(content).region(start,end);
            if (!match.find()) return -1;
            int offset = match.start(1);
            return offset - (int)content.substring(0,offset).chars().filter(c -> c == '\r').count();
        } catch (IOException badFile) { return -1; }
    }

    static int classOffset(String text, String name) throws Exception {
        try (var files = COMPILER.getStandardFileManager(null, null, null)) {
            JavacTask task = (JavacTask)COMPILER.getTask(Writer.nullWriter(), files, d -> {}, OPTIONS, null,
                    List.of(source(name + ".java",text)));
            var unit = task.parse().iterator().next();
            var positions = Trees.instance(task).getSourcePositions();
            class ClassFinder extends TreeScanner<Void, Void> {
                int start = -1;
                @Override public Void visitClass(ClassTree node, Void unused) {
                    if (name.contentEquals(node.getSimpleName()))
                        start = nameOffset(unit,positions,node,name);
                    return start < 0 ? super.visitClass(node,unused) : null;
                }
            }
            ClassFinder finder = new ClassFinder();
            finder.scan(unit,null);
            return finder.start;
        }
    }

    static List<String> parameters(JavacTask task, ExecutableElement symbol) {
        List<String> result = new ArrayList<>();
        for (var arg : symbol.getParameters()) result.add(task.getTypes().erasure(arg.asType()).toString());
        return result;
    }

    static int declaration(JavacTask original, Project project, String text, String file,
                           TypeElement owner, Element hit, String name) throws Exception {
        try (StandardJavaFileManager files = COMPILER.getStandardFileManager(null, null, null)) {
            files.setLocationFromPaths(StandardLocation.CLASS_PATH, project.binaries);
            JavacTask parser = (JavacTask) COMPILER.getTask(Writer.nullWriter(), files, d -> {}, OPTIONS, null,
                    List.of(source(file, text)));
            CompilationUnitTree unit = parser.parse().iterator().next();
            parser.analyze();
            Trees trees = Trees.instance(parser);
            List<String> signature = hit instanceof ExecutableElement ? parameters(original, (ExecutableElement)hit) : null;
            class Finder extends TreePathScanner<Void,Void> {
                int result = -1;
                @Override public Void visitClass(ClassTree type, Void p) {
                    Element e = trees.getElement(getCurrentPath());
                    if (!(e instanceof TypeElement) || !((TypeElement)e).getQualifiedName().contentEquals(owner.getQualifiedName()))
                        return super.visitClass(type,p);
                    if (hit instanceof TypeElement) result = nameOffset(unit, trees.getSourcePositions(), type, name);
                    else for (Tree member : type.getMembers()) {
                        Element candidate = trees.getElement(new TreePath(getCurrentPath(), member));
                        if (candidate == null || candidate.getKind() != hit.getKind()
                                || !candidate.getSimpleName().contentEquals(hit.getSimpleName())) continue;
                        if (signature != null && !signature.equals(parameters(parser,(ExecutableElement)candidate))) continue;
                        result = nameOffset(unit, trees.getSourcePositions(), member, name);
                        break;
                    }
                    return null;
                }
            }
            Finder finder = new Finder();
            finder.scan(unit, null);
            return finder.result;
        }
    }

    // Retain offline local discovery for unmanaged projects.
    static class Project {
        final Map<Path,String> labels = new HashMap<>();
        final boolean managed;
        final Set<Path> sources = new LinkedHashSet<>();
        final Set<Path> binaries = new LinkedHashSet<>();
        final Map<Path, Path> sourceJars = new HashMap<>();
        final Path home = Path.of(System.getProperty("user.home"));
        final Path gradle = Path.of(System.getenv().getOrDefault("GRADLE_USER_HOME", home.resolve(".gradle").toString()),
                "caches/modules-2/files-2.1");

        Project(String root, String file) throws IOException { this(root,file,false); }
        Project(String root, String file, boolean managed) throws IOException {
            this.managed = managed;
            if (managed) return;
            if (root.isEmpty()) return; // Single-file and example projects have no folder access.
            Path base = Path.of(root);
            Path folder = file.isEmpty() ? base : base.resolve(file).normalize().getParent();
            while (folder != null && folder.startsWith(base)) {
                if (folder.equals(base) || Files.isRegularFile(folder.resolve("pom.xml"))
                        || Files.isRegularFile(folder.resolve("build.gradle"))
                        || Files.isRegularFile(folder.resolve("build.gradle.kts"))) {
                    for (String name : List.of("src/main/java", "src/test/java", "src", "")) {
                        Path src = folder.resolve(name);
                        if (Files.isDirectory(src) && src.toRealPath().startsWith(base)) sources.add(src);
                    }
                    for (String name : List.of("lib", "libs")) {
                        Path libs = folder.resolve(name);
                        if (!Files.isDirectory(libs) || !libs.toRealPath().startsWith(base)) continue;
                        try (DirectoryStream<Path> jars = Files.newDirectoryStream(libs, "*.jar")) {
                            for (Path jar : jars) addJar(jar);
                        }
                    }
                    for (String name : List.of("pom.xml", "build.gradle", "build.gradle.kts")) {
                        Path build = folder.resolve(name);
                        if (!Files.isRegularFile(build, LinkOption.NOFOLLOW_LINKS) || Files.size(build) > 1048576) continue;
                        try {
                            if (name.equals("pom.xml")) maven(build);
                            else gradle(Files.readString(build));
                        } catch (Exception ignored) {
                            // A partially edited manifest must not prevent standalone diagnostics.
                        }
                    }
                }
                folder = folder.getParent();
            }
        }

        void addJar(Path jar) {
            String file = jar.getFileName().toString();
            if (!Files.isRegularFile(jar, LinkOption.NOFOLLOW_LINKS) || binaries.size() >= 256
                    || file.endsWith("-sources.jar") || file.endsWith("-javadoc.jar")) return;
            binaries.add(jar);
            Path src = jar.resolveSibling(file.substring(0, file.length() - 4) + "-sources.jar");
            if (Files.isRegularFile(src, LinkOption.NOFOLLOW_LINKS)) sourceJars.put(jar, src);
        }

        static String child(Node node, String name) {
            for (Node item = node.getFirstChild(); item != null; item = item.getNextSibling()) {
                if (item.getNodeName().equals(name)) return item.getTextContent().trim();
            }
            return "";
        }
        void maven(Path file) throws Exception {
            DocumentBuilderFactory factory = DocumentBuilderFactory.newInstance();
            factory.setFeature("http://apache.org/xml/features/disallow-doctype-decl", true);
            factory.setAttribute(javax.xml.XMLConstants.ACCESS_EXTERNAL_DTD, "");
            factory.setAttribute(javax.xml.XMLConstants.ACCESS_EXTERNAL_SCHEMA, "");
            var doc = factory.newDocumentBuilder().parse(file.toFile());
            var properties = doc.getElementsByTagName("properties").item(0);
            var deps = doc.getElementsByTagName("dependency");
            for (int i = 0; i < deps.getLength(); i++) {
                Node d = deps.item(i);
                String version = child(d, "version");
                if (properties != null && version.startsWith("${") && version.endsWith("}"))
                    version = child(properties, version.substring(2, version.length() - 1));
                coordinate(child(d, "groupId"), child(d, "artifactId"), version);
            }
        }
        void gradle(String text) throws IOException {
            Matcher m = Pattern.compile("[\"']([\\w.-]+):([\\w.-]+):([\\w.+-]+)[\"']").matcher(text);
            while (m.find()) coordinate(m.group(1), m.group(2), m.group(3));
        }
        void coordinate(String group, String artifact, String version) throws IOException {
            if (!group.matches("[\\w-]+(?:\\.[\\w-]+)*") || !artifact.matches("[\\w-][\\w.-]*")
                    || !version.matches("[\\w-][\\w.+-]*")) return;
            String file = artifact + "-" + version;
            addJar(home.resolve(".m2/repository").resolve(group.replace('.', '/')).resolve(artifact)
                    .resolve(version).resolve(file + ".jar"));
            Path cache = gradle.resolve(group).resolve(artifact).resolve(version);
            if (!Files.isDirectory(cache)) return;
            Path jar = null, src = null;
            try (DirectoryStream<Path> hashes = Files.newDirectoryStream(cache)) {
                for (Path hash : hashes) {
                    if (Files.isRegularFile(hash.resolve(file + ".jar"))) jar = hash.resolve(file + ".jar");
                    if (Files.isRegularFile(hash.resolve(file + "-sources.jar"))) src = hash.resolve(file + "-sources.jar");
                }
            }
            if (jar != null) {
                addJar(jar);
                if (src != null) sourceJars.put(jar, src);
            }
        }
    }
}
