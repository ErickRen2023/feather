import com.sun.source.tree.*;
import com.sun.source.util.*;
import java.io.*;
import java.lang.reflect.Method;
import java.net.*;
import java.nio.file.*;
import java.util.*;
import javax.annotation.processing.Processor;
import javax.lang.model.element.*;
import javax.tools.*;

// Runs only for an imported, trusted module declaring org.projectlombok:lombok.
// No service discovery: do not execute other processors on the application classpath.
final class FeatherLombok implements AutoCloseable {
    private final URLClassLoader loader;
    private Method origin;

    FeatherLombok(String path) throws Exception {
        loader = new URLClassLoader(new URL[]{Path.of(path).toUri().toURL()}, ClassLoader.getPlatformClassLoader());
    }

    void enable(JavacTask task) throws Exception {
        Processor processor = (Processor) loader.loadClass("lombok.launch.AnnotationProcessorHider$AnnotationProcessor")
                .getConstructor().newInstance();
        task.setProcessors(List.of(processor));
    }

    @Override public void close() throws IOException { loader.close(); }

    // javac does not process annotations on implicitly loaded sources. Ask the
    // compiler which files it actually needs, then submit those as explicit units.
    static CompilationUnitTree collect(JavacTask discovery, List<JavaFileObject> files, Path root) throws IOException {
        Set<URI> seen = new HashSet<>();
        discovery.addTaskListener(new TaskListener() {
            @Override public void finished(TaskEvent event) {
                if (event.getKind() != TaskEvent.Kind.PARSE) return;
                URI uri = event.getSourceFile().toUri();
                if (!"file".equals(uri.getScheme()) || !seen.add(uri)) return;
                try {
                    Path path = Path.of(uri).toRealPath();
                    if (path.startsWith(root) && Files.size(path) <= FeatherJava.MAX_SOURCE)
                        files.add(FeatherJava.snapshot(uri, Files.readString(path).replace("\r\n","\n").replace('\r','\n')));
                } catch (IOException ignored) { /* retain normal javac diagnostics */ }
            }
        });
        CompilationUnitTree unit = discovery.parse().iterator().next();
        discovery.analyze();
        return unit;
    }

    // Lombok records the exact generating node on the transformed javac tree.
    // Keep this version-sensitive hook local. Source positions below also work
    // on versions which no longer expose the shadow loader.
    Tree generatedBy(Tree tree) {
        try {
            if (origin == null) {
                Method shadow = loader.loadClass("lombok.launch.Main").getDeclaredMethod("getShadowClassLoader");
                shadow.setAccessible(true);
                ClassLoader classes = (ClassLoader) shadow.invoke(null);
                origin = classes.loadClass("lombok.javac.handlers.JavacHandlerUtil")
                        .getMethod("getGeneratedBy", Class.forName("com.sun.tools.javac.tree.JCTree"));
            }
            return (Tree) origin.invoke(null, tree);
        } catch (ReflectiveOperationException | LinkageError unsupported) {
            return null;
        }
    }

    int[] locate(Trees trees, TreePath path) {
        if (!(path.getLeaf() instanceof MethodTree)) return null;
        MethodTree method = (MethodTree)path.getLeaf();
        CompilationUnitTree unit = path.getCompilationUnit();
        SourcePositions positions = trees.getSourcePositions();
        Tree generator = generatedBy(method);
        long start = positions.getStartPosition(unit, method);
        long end = positions.getEndPosition(unit, method);
        // Some Lombok releases tag a boolean accessor with the field, not the
        // annotation. Only inspect the owning class and its actual declarations.
        class Origins extends TreePathScanner<Void,Void> {
            AnnotationTree annotation;
            List<? extends VariableTree> variables;
            VariableTree field;
            @Override public Void visitAnnotation(AnnotationTree a, Void unused) {
                Element symbol = trees.getElement(new TreePath(getCurrentPath(), a.getAnnotationType()));
                if (!(symbol instanceof TypeElement)) return null;
                String name = ((TypeElement)symbol).getQualifiedName().toString();
                if (!List.of("lombok.Getter","lombok.Setter","lombok.Data","lombok.Builder").contains(name)) return null;
                TreePath owner = getCurrentPath().getParentPath().getParentPath();
                boolean exact = a == generator || (positions.getStartPosition(unit,a) == start && positions.getEndPosition(unit,a) == end);
                if (!exact) {
                    if (!(generator instanceof VariableTree) || !name.equals("lombok.Data") && !name.equals("lombok.Getter")) return null;
                    if (!(owner.getLeaf() instanceof ClassTree)
                            || !((ClassTree)owner.getLeaf()).getMembers().contains(generator)) return null;
                }
                if (!exact && annotation != null && name.equals("lombok.Data")) return null;
                annotation = a;
                if (owner.getLeaf() instanceof VariableTree) field = (VariableTree)owner.getLeaf();
                if (owner.getLeaf() instanceof MethodTree) variables = ((MethodTree)owner.getLeaf()).getParameters();
                if (owner.getLeaf() instanceof ClassTree) {
                    List<VariableTree> members = new ArrayList<>();
                    for (Tree member : ((ClassTree)owner.getLeaf()).getMembers())
                        if (member instanceof VariableTree) members.add((VariableTree)member);
                    variables = members;
                }
                return null;
            }
        }
        Origins found = new Origins();
        found.scan(unit, null);
        if (found.annotation == null) return null;
        if (found.field == null && found.variables != null && method.getBody() != null) {
            // Bind the assignment or return expression to the real field.
            // For builders, the backing field belongs to the generated builder
            // type, so match it to the annotated class/constructor/factory inputs.
            new TreePathScanner<Void,Void>() {
                @Override public Void visitMemberSelect(MemberSelectTree m, Void unused) {
                    Element e = trees.getElement(getCurrentPath());
                    if (e != null && e.getKind() == ElementKind.FIELD && found.field == null
                            && (getCurrentPath().getParentPath().getLeaf() instanceof AssignmentTree
                            || getCurrentPath().getParentPath().getLeaf() instanceof ReturnTree)) {
                        for (VariableTree v : found.variables) {
                            if (v.getName().contentEquals(e.getSimpleName())) found.field = v;
                        }
                    }
                    return super.visitMemberSelect(m, unused);
                }
            }.scan(path,null);
        }
        int from = (int)positions.getStartPosition(unit, found.annotation);
        int to = (int)positions.getEndPosition(unit, found.annotation.getAnnotationType());
        int field = -1, length = 0;
        if (found.field != null) {
            field = FeatherJava.nameOffset(unit, positions, found.field, found.field.getName().toString());
            length = found.field.getName().length();
        }
        return new int[]{from, to, field, field + length};
    }
}
