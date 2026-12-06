import "./process-shim.js";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { ThemeProvider } from "next-themes";
import AiOperationLab from "../../components/admin/AiOperationLab";

const root = createRoot(document.getElementById("root"));
window.showLab = (props) =>
  flushSync(() =>
    root.render(
      <ThemeProvider attribute="class" defaultTheme="light" disableTransitionOnChange>
        <AiOperationLab key={props.operation.id} {...props} />
      </ThemeProvider>,
    ),
  );
