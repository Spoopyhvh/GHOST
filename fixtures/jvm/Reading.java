import java.util.List;

public record Reading(int sequence, List<String> labels, double[] samples) {}
